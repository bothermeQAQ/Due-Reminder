/**
 * Provider-independent interface for semantic extraction.
 *
 * Due Reminder does not depend on any AI vendor. A provider adapter implements SemanticProvider
 * (send instructions + source text + the contract's JSON Schema, return JSON and token usage) and
 * registers itself in providers/index.ts. Semantic extraction stays unavailable until the owner
 * turns it on and names a registered provider and a model.
 *
 * Configuration lives in server-side environment variables only (see semanticConfig and
 * docs/AI_PROVIDER_INTEGRATION.md). Credentials are read by the adapter from the environment and
 * never pass through this module, logs, the database, the browser or the iOS app.
 */
import { CONTRACT_VERSION, INSTRUCTIONS_VERSION } from "./versions";

export interface SemanticRequest {
  /** Versioned instructions (instructions.ts). */
  instructions: string;
  /** Course context and fenced source text for one chunk (context.ts). */
  input: string;
  /** JSON Schema of the extraction contract. */
  schema: Record<string, unknown>;
  schemaName: string;
  maxOutputTokens: number;
  /** Aborted when the request times out or the run is cancelled. */
  signal: AbortSignal;
  /** For the adapter's own logging and idempotency, never sent as content. */
  metadata: { runId: string; chunk: number; chunks: number; contractVersion: string; instructionsVersion: string };
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  /** Input tokens the provider served from its own prompt cache, when it reports them. */
  cachedInputTokens?: number;
  /** Of outputTokens, those the model spent reasoning, when it reports them. */
  reasoningTokens?: number;
}

export interface SemanticResponse {
  /** Parsed JSON, or the raw JSON text. Validated against the contract by the caller. */
  output: unknown;
  /** As the provider reports it. Never estimated by the adapter. */
  usage: TokenUsage | null;
  /** Model identifier the provider says it used. */
  model?: string | null;
  finishReason?: "complete" | "length" | "refused" | "other";
}

export type ProviderErrorKind = "cancelled" | "timeout" | "rate_limited" | "unavailable" | "invalid_request" | "unauthorized" | "refused" | "output_invalid" | "budget" | "other";

/** Errors an adapter throws. `retryable` decides whether the orchestrator tries again. */
export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    readonly retryable: boolean,
    /** Wait at least this long before retrying (from a Retry-After header, for example). */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export interface SemanticProvider {
  /** Registered name ("mock" in tests). */
  readonly name: string;
  readonly model: string | null;
  extract(req: SemanticRequest): Promise<SemanticResponse>;
}

export interface SemanticConfig {
  enabled: boolean;
  provider: string | null;
  model: string | null;
  /** Name of the service shown in the consent text ("Your syllabus text is sent to …"). */
  serviceLabel: string | null;
  timeoutMs: number;
  maxAttempts: number;
  maxChunkChars: number;
  maxSourceChars: number;
  maxOutputTokens: number;
  maxTokensPerRun: number;
  dailyTokenBudget: number;
  requestsPerMinute: number;
  /** USD per million tokens. Null: cost is unknown and reported as such. */
  priceInputPerMTok: number | null;
  priceOutputPerMTok: number | null;
  dailyCostLimitUsd: number | null;
  allowMock: boolean;
  production: boolean;
}

function num(name: string, fallback: number, env: Record<string, string | undefined>): number {
  const v = env[name];
  if (v === undefined || v.trim() === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function optionalNum(name: string, env: Record<string, string | undefined>): number | null {
  const v = env[name];
  if (v === undefined || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const text = (v: string | undefined) => (v && v.trim() ? v.trim() : null);

export function semanticConfig(env: Record<string, string | undefined> = process.env): SemanticConfig {
  return {
    enabled: env.SEMANTIC_EXTRACTION_ENABLED === "true",
    provider: text(env.SEMANTIC_PROVIDER)?.toLowerCase() ?? null,
    model: text(env.SEMANTIC_MODEL),
    serviceLabel: text(env.SEMANTIC_SERVICE_LABEL),
    timeoutMs: num("SEMANTIC_TIMEOUT_MS", 180_000, env),
    maxAttempts: Math.max(1, Math.min(5, num("SEMANTIC_MAX_ATTEMPTS", 3, env))),
    maxChunkChars: Math.max(2_000, num("SEMANTIC_MAX_CHUNK_CHARS", 24_000, env)),
    maxSourceChars: num("SEMANTIC_MAX_SOURCE_CHARS", 400_000, env),
    maxOutputTokens: num("SEMANTIC_MAX_OUTPUT_TOKENS", 16_000, env),
    maxTokensPerRun: num("SEMANTIC_MAX_TOKENS_PER_RUN", 250_000, env),
    dailyTokenBudget: num("SEMANTIC_DAILY_TOKEN_BUDGET", 2_000_000, env),
    requestsPerMinute: Math.max(1, num("SEMANTIC_REQUESTS_PER_MINUTE", 20, env)),
    priceInputPerMTok: optionalNum("SEMANTIC_PRICE_INPUT_PER_MTOK", env),
    priceOutputPerMTok: optionalNum("SEMANTIC_PRICE_OUTPUT_PER_MTOK", env),
    dailyCostLimitUsd: optionalNum("SEMANTIC_DAILY_COST_LIMIT_USD", env),
    allowMock: env.SEMANTIC_ALLOW_MOCK === "true",
    production: env.NODE_ENV === "production",
  };
}

type Factory = (config: SemanticConfig) => SemanticProvider;
const registry = new Map<string, Factory>();

/** Adds a provider adapter under a name. Adapters register from providers/index.ts. */
export function registerSemanticProvider(name: string, factory: Factory): void {
  registry.set(name.toLowerCase(), factory);
}

/** For tests: removes an adapter. */
export function unregisterSemanticProvider(name: string): void {
  registry.delete(name.toLowerCase());
}

export function registeredProviders(): string[] {
  return [...registry.keys()];
}

export type SemanticUnavailable = "disabled" | "no_provider" | "unknown_provider" | "no_model" | "no_key" | "no_budget" | "mock_not_allowed";

export interface SemanticStatus {
  available: boolean;
  reason: SemanticUnavailable | null;
  provider: string | null;
  model: string | null;
  serviceLabel: string | null;
  contractVersion: string;
  instructionsVersion: string;
}

/**
 * Whether semantic extraction can run, and why not. Never throws. The mock adapter is refused in
 * production whatever the configuration says.
 */
export function semanticStatus(config: SemanticConfig = semanticConfig()): SemanticStatus {
  const base = { provider: config.provider, model: config.model, serviceLabel: config.serviceLabel, contractVersion: CONTRACT_VERSION, instructionsVersion: INSTRUCTIONS_VERSION };
  const no = (reason: SemanticUnavailable): SemanticStatus => ({ ...base, available: false, reason });
  if (!config.enabled) return no("disabled");
  if (!config.provider) return no("no_provider");
  if (config.provider === "mock" && (config.production || !config.allowMock)) return no("mock_not_allowed");
  if (!registry.has(config.provider)) return no("unknown_provider");
  if (!config.model) return no("no_model");
  return { ...base, available: true, reason: null };
}

/** The configured provider, or null when semantic extraction is unavailable. */
export function semanticProvider(config: SemanticConfig = semanticConfig()): SemanticProvider | null {
  if (!semanticStatus(config).available) return null;
  return registry.get(config.provider!)!(config);
}
