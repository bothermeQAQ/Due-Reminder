/**
 * Runs one semantic extraction: chunks the source, calls the provider for each chunk with a timeout,
 * bounded retries and a request rate limit, enforces token and spending budgets, accounts for usage
 * as the provider reports it, then merges the chunks and validates the merged result once (so
 * duplicates and conflicts across chunks are settled in one place).
 *
 * A run succeeds only when every chunk succeeds. A partial result is never used or stored as a
 * success, because applying it would make the missing part look deleted.
 */
import { DateTime } from "luxon";
import { extractionJsonSchema } from "./contract";
import { buildChunks, estimateTokens, SourceTooLargeError, type CourseContext, type SourceDocument } from "./context";
import { extractionInstructions } from "./instructions";
import { ProviderError, type ProviderErrorKind, type SemanticConfig, type SemanticProvider } from "./provider";
import { validateExtraction, type ValidatedExtraction } from "./validate";
import { CONTRACT_VERSION, INSTRUCTIONS_VERSION } from "./versions";

export interface RunUsage {
  requests: number;
  retries: number;
  /** Provider-reported tokens. Null when the provider did not report usage (never estimated). */
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  /** Of outputTokens, those spent reasoning, when the provider reports them. */
  reasoningTokens: number | null;
  /** From configured prices and reported tokens; null when either is unknown. */
  costUsd: number | null;
}

export type RunErrorKind = ProviderErrorKind | "too_large" | "budget" | "cancelled" | "validation";

export interface RunOutcome {
  status: "succeeded" | "failed" | "skipped";
  errorKind: RunErrorKind | null;
  error: string | null;
  /** Whether trying again later may help. */
  retryable: boolean;
  extraction: ValidatedExtraction | null;
  /** The chunks' answers merged, before validation: for benchmark recordings, never stored. */
  raw?: Record<string, unknown>;
  usage: RunUsage;
  chunks: number;
  model: string | null;
  timings: { totalMs: number; chunkMs: number[] };
}

export interface RunInput {
  runId: string;
  documents: SourceDocument[];
  context: CourseContext;
  provider: SemanticProvider;
  config: SemanticConfig;
  /** Tokens left in today's budget (all runs); null when not tracked. */
  remainingDailyTokens?: number | null;
  /** Spend left today in USD; null when prices or a limit aren't configured. */
  remainingDailyUsd?: number | null;
  signal?: AbortSignal;
  /** Test hook: replaces setTimeout-based waiting. */
  sleep?: (ms: number) => Promise<void>;
}

/** Requests per minute, per process. The daily budgets are enforced from the database by the caller. */
class RateLimiter {
  private stamps: number[] = [];
  constructor(private perMinute: number) {}
  async acquire(sleep: (ms: number) => Promise<void>): Promise<void> {
    for (;;) {
      const now = Date.now();
      this.stamps = this.stamps.filter((t) => now - t < 60_000);
      if (this.stamps.length < this.perMinute) {
        this.stamps.push(now);
        return;
      }
      await sleep(60_000 - (now - this.stamps[0]) + 5);
    }
  }
}
const limiters = new Map<number, RateLimiter>();
function limiterFor(perMinute: number): RateLimiter {
  let l = limiters.get(perMinute);
  if (!l) limiters.set(perMinute, (l = new RateLimiter(perMinute)));
  return l;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function costOf(usage: Pick<RunUsage, "inputTokens" | "outputTokens">, config: SemanticConfig): number | null {
  if (usage.inputTokens == null || usage.outputTokens == null || config.priceInputPerMTok == null || config.priceOutputPerMTok == null) return null;
  return Number(((usage.inputTokens / 1e6) * config.priceInputPerMTok + (usage.outputTokens / 1e6) * config.priceOutputPerMTok).toFixed(6));
}

export async function runSemanticExtraction(input: RunInput): Promise<RunOutcome> {
  const started = Date.now();
  const { config, provider } = input;
  const sleep = input.sleep ?? defaultSleep;
  const usage: RunUsage = { requests: 0, retries: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, costUsd: null };
  let reported = true;
  const chunkMs: number[] = [];
  let model: string | null = provider.model;
  const done = (status: RunOutcome["status"], errorKind: RunErrorKind | null, error: string | null, retryable: boolean, extraction: ValidatedExtraction | null, chunks: number): RunOutcome => {
    if (!reported) {
      usage.inputTokens = null;
      usage.outputTokens = null;
      usage.cachedInputTokens = null;
      usage.reasoningTokens = null;
    }
    usage.costUsd = costOf(usage, config);
    return { status, errorKind, error, retryable, extraction, usage, chunks, model, timings: { totalMs: Date.now() - started, chunkMs } };
  };

  let built;
  try {
    built = buildChunks(input.documents, input.context, { maxChunkChars: config.maxChunkChars, maxTotalChars: config.maxSourceChars });
  } catch (e) {
    if (e instanceof SourceTooLargeError) return done("skipped", "too_large", e.message, false, null, 0);
    throw e;
  }
  const { chunks, boundary } = built;
  if (!chunks.length) return done("succeeded", null, null, false, validateExtraction({ contractVersion: CONTRACT_VERSION, obligations: [] }, input.documents, ctxOf(input)), 0);

  const instructions = extractionInstructions(boundary);
  const schema = extractionJsonSchema();
  // Worst case for this run, before spending anything.
  const planned = chunks.reduce((n, c) => n + estimateTokens(c.input.length + instructions.length) + config.maxOutputTokens, 0);
  if (planned > config.maxTokensPerRun) return done("skipped", "budget", `This source needs up to ${planned} tokens; the limit per run is ${config.maxTokensPerRun}.`, false, null, chunks.length);
  if (input.remainingDailyTokens != null && planned > input.remainingDailyTokens) return done("skipped", "budget", "Today's token budget is used up.", true, null, chunks.length);
  if (input.remainingDailyUsd != null && config.priceInputPerMTok != null && config.priceOutputPerMTok != null) {
    const worst = (planned / 1e6) * Math.max(config.priceInputPerMTok, config.priceOutputPerMTok);
    if (worst > input.remainingDailyUsd) return done("skipped", "budget", "Today's spending limit is reached.", true, null, chunks.length);
  }

  const outputs: unknown[] = [];
  const limiter = limiterFor(config.requestsPerMinute);
  for (const chunk of chunks) {
    const t0 = Date.now();
    let attempt = 0;
    for (;;) {
      if (input.signal?.aborted) return done("failed", "cancelled", "The run was cancelled.", true, null, chunks.length);
      attempt++;
      await limiter.acquire(sleep);
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), config.timeoutMs);
      const onAbort = () => ac.abort();
      input.signal?.addEventListener("abort", onAbort, { once: true });
      usage.requests++;
      try {
        const res = await provider.extract({
          instructions,
          input: chunk.input,
          schema,
          schemaName: "deadline_extraction",
          maxOutputTokens: config.maxOutputTokens,
          signal: ac.signal,
          metadata: { runId: input.runId, chunk: chunk.index, chunks: chunks.length, contractVersion: CONTRACT_VERSION, instructionsVersion: INSTRUCTIONS_VERSION },
        });
        if (res.usage) {
          usage.inputTokens! += res.usage.inputTokens;
          usage.outputTokens! += res.usage.outputTokens;
          usage.cachedInputTokens! += res.usage.cachedInputTokens ?? 0;
          usage.reasoningTokens! += res.usage.reasoningTokens ?? 0;
        } else reported = false;
        if (res.model) model = res.model;
        if (res.finishReason === "refused") throw new ProviderError("refused", "The provider declined this source.", false);
        // An answer cut off at the output limit is never used, even if what arrived parses: its missing
        // part would look like deleted work. Asking again with the same limit would be cut off again.
        if (res.finishReason === "length") throw new ProviderError("output_invalid", "The answer was cut off at the output token limit.", false);
        // A response that isn't the contract may be a one-off: try again within the attempt budget.
        const check = validateExtraction(res.output, input.documents, ctxOf(input));
        if (!check.ok) throw new ProviderError("output_invalid", check.issues[0]?.message ?? "Invalid output.", true);
        outputs.push(typeof res.output === "string" ? JSON.parse(res.output) : res.output);
        break;
      } catch (e) {
        const err = e instanceof ProviderError ? e : new ProviderError("other", (e as Error).message ?? "Provider failure.", false);
        if (input.signal?.aborted) return done("failed", "cancelled", "The run was cancelled.", true, null, chunks.length);
        if (!err.retryable || attempt >= config.maxAttempts) return done("failed", err.kind, err.message, err.retryable, null, chunks.length);
        usage.retries++;
        const backoff = Math.min(30_000, err.retryAfterMs ?? 1_000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250));
        await sleep(backoff);
      } finally {
        clearTimeout(timer);
        input.signal?.removeEventListener("abort", onAbort);
      }
      if (reported && usage.inputTokens! + usage.outputTokens! > config.maxTokensPerRun) return done("failed", "budget", "The run used more tokens than allowed per run.", false, null, chunks.length);
    }
    chunkMs.push(Date.now() - t0);
    if (reported && usage.inputTokens! + usage.outputTokens! > config.maxTokensPerRun) return done("failed", "budget", "The run used more tokens than allowed per run.", false, null, chunks.length);
  }

  const merged = mergeChunkOutputs(outputs);
  const extraction = validateExtraction(merged, input.documents, ctxOf(input));
  if (!extraction.ok) return { ...done("failed", "validation", extraction.issues[0]?.message ?? "Invalid result.", false, null, chunks.length), raw: merged };
  return { ...done("succeeded", null, null, false, extraction, chunks.length), raw: merged };
}

function ctxOf(input: RunInput) {
  return { timezone: input.context.timezone, term: input.context.term, reference: DateTime.fromISO(input.context.reference, { zone: input.context.timezone }) };
}

/** One result from several chunks. Ids are made unique per chunk; references follow them. */
export function mergeChunkOutputs(outputs: unknown[]): Record<string, unknown> {
  const obligations: unknown[] = [];
  const meetings: unknown[] = [];
  const policies: unknown[] = [];
  outputs.forEach((raw, i) => {
    const o = raw as { obligations?: Array<Record<string, unknown>>; meetings?: unknown[]; policies?: unknown[] };
    const ids = new Set((o.obligations ?? []).map((x) => x.id));
    for (const ob of o.obligations ?? []) {
      const copy = structuredClone(ob);
      copy.id = `c${i}-${String(ob.id)}`;
      const s = copy.schedule as { type?: string; to?: string } | undefined;
      if (s?.type === "relative" && s.to && ids.has(s.to)) s.to = `c${i}-${s.to}`;
      obligations.push(copy);
    }
    meetings.push(...(o.meetings ?? []));
    policies.push(...(o.policies ?? []));
  });
  return { contractVersion: CONTRACT_VERSION, obligations, meetings, policies };
}
