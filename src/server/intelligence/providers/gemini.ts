/**
 * Google Gemini adapter: the Gemini API's generateContent, with plain fetch.
 *
 * Instructions go in systemInstruction, the chunk in one user message, and the contract's JSON
 * Schema in generationConfig.responseJsonSchema. No tools. The key is GEMINI_API_KEY, read here,
 * server-side only, sent in the x-goog-api-key header. Request and response bodies are never logged
 * or put in error messages.
 *
 * Thinking: GEMINI_THINKING_LEVEL (low, medium, high, xhigh; Google's documented levels for Gemini 4
 * models), "low" when unset. The model's own default is "high", which spent most of the output on
 * thinking and cut answers off at the output limit, a limit that includes thinking.
 *
 * Usage: Gemini reports thinking tokens (thoughtsTokenCount) apart from the answer
 * (candidatesTokenCount), and bills both as output. outputTokens is their sum, so budgets and cost
 * count what is billed; reasoningTokens is the thinking part of it.
 */
import { ProviderError, registerSemanticProvider, type SemanticRequest, type SemanticResponse } from "../provider";

const API = "https://generativelanguage.googleapis.com/v1beta/models";

const THINKING_LEVELS = new Set(["low", "medium", "high", "xhigh"]);

const REFUSED = new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION", "IMAGE_SAFETY"]);

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; cachedContentTokenCount?: number };
  modelVersion?: string;
  error?: { code?: number; status?: string; message?: string; details?: Array<{ "@type"?: string; retryDelay?: string }> };
}

export function registerGemini(): void {
  registerSemanticProvider("gemini", (config) => ({
    name: "gemini",
    model: config.model,
    extract: (req) => geminiExtract(config.model!, req),
  }));
}

/**
 * Gemini compiles the response schema into a decoding grammar and rejects the contract's full schema
 * as too large ("too many states"). It gets the structure (types, properties, required, enums,
 * unions); lengths, item limits, patterns and defaults are left to validate.ts, which checks every
 * response against the complete contract anyway.
 */
const LEFT_TO_VALIDATION = new Set(["$schema", "minLength", "maxLength", "minItems", "maxItems", "pattern", "default", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"]);

export function responseSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(responseSchema);
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (LEFT_TO_VALIDATION.has(k)) continue;
    if (k === "const") out.enum = [v];
    else if (k === "properties" && v && typeof v === "object") out[k] = Object.fromEntries(Object.entries(v).map(([name, s]) => [name, responseSchema(s)]));
    else out[k] = responseSchema(v);
  }
  return out;
}

/** Seconds from Retry-After, or from the API's RetryInfo ("13s"). */
function retryAfter(res: Response, body: GeminiResponse | null): number | undefined {
  const header = Number(res.headers.get("retry-after"));
  if (Number.isFinite(header) && header > 0) return header * 1000;
  const delay = body?.error?.details?.find((d) => d["@type"]?.endsWith("RetryInfo"))?.retryDelay;
  const s = delay ? Number.parseFloat(delay) : NaN;
  return Number.isFinite(s) && s > 0 ? s * 1000 : undefined;
}

/** The API's own short error text, without anything that looks like a key. */
function reason(body: GeminiResponse | null, status: number): string {
  const msg = (body?.error?.message ?? "").replace(/AIza[\w-]{10,}/g, "[key]").slice(0, 240);
  return `Gemini ${status}${body?.error?.status ? ` ${body.error.status}` : ""}${msg ? `: ${msg}` : ""}`;
}

export async function geminiExtract(model: string, req: SemanticRequest, fetchImpl: typeof fetch = fetch): Promise<SemanticResponse> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new ProviderError("unauthorized", "GEMINI_API_KEY is not set.", false);
  const thinkingLevel = (process.env.GEMINI_THINKING_LEVEL ?? "").trim().toLowerCase() || "low";
  if (!THINKING_LEVELS.has(thinkingLevel)) throw new ProviderError("invalid_request", "GEMINI_THINKING_LEVEL must be low, medium, high or xhigh.", false);
  let res: Response;
  try {
    res = await fetchImpl(`${API}/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: req.instructions }] },
        contents: [{ role: "user", parts: [{ text: req.input }] }],
        generationConfig: {
          responseMimeType: "application/json",
          responseJsonSchema: responseSchema(req.schema),
          maxOutputTokens: req.maxOutputTokens,
          candidateCount: 1,
          thinkingConfig: { thinkingLevel },
        },
      }),
      signal: req.signal,
    });
  } catch (e) {
    if (req.signal.aborted || (e as Error).name === "AbortError" || (e as Error).name === "TimeoutError") throw new ProviderError("timeout", "Gemini did not answer in time.", true);
    throw new ProviderError("unavailable", "Gemini could not be reached.", true);
  }

  let body: GeminiResponse | null = null;
  try {
    body = (await res.json()) as GeminiResponse;
  } catch {
    if (req.signal.aborted) throw new ProviderError("timeout", "Gemini did not answer in time.", true);
    body = null;
  }

  if (!res.ok) {
    const s = res.status;
    if (s === 429) throw new ProviderError("rate_limited", reason(body, s), true, retryAfter(res, body));
    if (s === 401 || s === 403) throw new ProviderError("unauthorized", reason(body, s), false);
    if (s === 408 || s >= 500) throw new ProviderError("unavailable", reason(body, s), true, retryAfter(res, body));
    throw new ProviderError("invalid_request", reason(body, s), false);
  }
  if (!body) throw new ProviderError("unavailable", "Gemini returned an unreadable response.", true);

  const u = body.usageMetadata;
  const usage =
    u && typeof u.promptTokenCount === "number"
      ? {
          inputTokens: u.promptTokenCount,
          outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
          ...(u.thoughtsTokenCount != null ? { reasoningTokens: u.thoughtsTokenCount } : {}),
          ...(u.cachedContentTokenCount != null ? { cachedInputTokens: u.cachedContentTokenCount } : {}),
        }
      : null;
  const modelUsed = body.modelVersion ?? model;

  if (body.promptFeedback?.blockReason) return { output: null, usage, model: modelUsed, finishReason: "refused" };
  const candidate = body.candidates?.[0];
  const finish = candidate?.finishReason ?? "";
  if (REFUSED.has(finish)) return { output: null, usage, model: modelUsed, finishReason: "refused" };
  const finishReason = finish === "STOP" ? "complete" : finish === "MAX_TOKENS" ? "length" : "other";

  const text = (candidate?.content?.parts ?? [])
    .filter((p) => !p.thought && typeof p.text === "string")
    .map((p) => p.text)
    .join("");
  // Text that isn't JSON is returned as it is, so the tokens it cost are still counted; validation
  // rejects it.
  let output: unknown = text;
  try {
    output = JSON.parse(text);
  } catch {
    /* left as text */
  }
  return { output, usage, model: modelUsed, finishReason };
}
