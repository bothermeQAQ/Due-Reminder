import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractionJsonSchema } from "../../src/server/intelligence/contract";
import { semanticConfig, semanticStatus } from "../../src/server/intelligence/index";
import { ProviderError, type SemanticRequest } from "../../src/server/intelligence/provider";
import { geminiExtract, responseSchema } from "../../src/server/intelligence/providers/gemini";
import { CONTRACT_VERSION } from "../../src/server/intelligence/versions";

// Recorded response shapes only: these tests never call the network.
const KEY = "test-key-not-real";
const empty = { contractVersion: CONTRACT_VERSION, obligations: [], meetings: [], policies: [] };

function req(over: Partial<SemanticRequest> = {}): SemanticRequest {
  return {
    instructions: "INSTRUCTIONS",
    input: "SOURCE",
    schema: extractionJsonSchema(),
    schemaName: "deadline_extraction",
    maxOutputTokens: 1000,
    signal: new AbortController().signal,
    metadata: { runId: "r", chunk: 0, chunks: 1, contractVersion: CONTRACT_VERSION, instructionsVersion: "x" },
    ...over,
  };
}

function reply(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const ok = (text: string, finishReason = "STOP", usage: unknown = { promptTokenCount: 100, candidatesTokenCount: 40, thoughtsTokenCount: 60, totalTokenCount: 200 }) => ({
  candidates: [{ content: { role: "model", parts: [{ text: "thinking summary", thought: true }, { text }] }, finishReason }],
  usageMetadata: usage ?? undefined,
  modelVersion: "gemini-test-001",
});

async function failure(p: Promise<unknown>): Promise<ProviderError> {
  try {
    await p;
  } catch (e) {
    return e as ProviderError;
  }
  throw new Error("expected a ProviderError");
}

describe("Gemini adapter", () => {
  beforeEach(() => {
    process.env.GEMINI_API_KEY = KEY;
  });
  afterEach(() => {
    delete process.env.GEMINI_API_KEY;
  });

  it("sends instructions, source and schema, and reads JSON, usage and model", async () => {
    const { fetchImpl, calls } = reply(200, ok(JSON.stringify(empty)));
    const res = await geminiExtract("gemini-x", req(), fetchImpl);
    expect(res.output).toEqual(empty);
    expect(res.finishReason).toBe("complete");
    expect(res.model).toBe("gemini-test-001");
    // Thinking is billed as output: outputTokens counts it, reasoningTokens says how much.
    expect(res.usage).toEqual({ inputTokens: 100, outputTokens: 100, reasoningTokens: 60 });

    const { url, init } = calls[0];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-x:generateContent");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe(KEY);
    const body = JSON.parse(String(init.body));
    expect(body.systemInstruction.parts[0].text).toBe("INSTRUCTIONS");
    expect(body.contents).toEqual([{ role: "user", parts: [{ text: "SOURCE" }] }]);
    expect(body.generationConfig.responseMimeType).toBe("application/json");
    expect(body.generationConfig.maxOutputTokens).toBe(1000);
    // Google's documented thinking level for Gemini 4, low unless configured.
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "low" });
    expect(body.tools).toBeUndefined();
    expect(String(init.body)).not.toContain(KEY);
  });

  it("gives Gemini the contract's structure and leaves limits to validation", () => {
    const s = responseSchema(extractionJsonSchema()) as Record<string, unknown>;
    const text = JSON.stringify(s);
    for (const k of ["$schema", "maxLength", "minLength", "maxItems", "minItems", "pattern", "default", "const"]) expect(text).not.toContain(`"${k}"`);
    expect(text).toContain('"enum":["1.0.0"]');
    expect(text).toContain('"enum":["required","optional","conditional"]');
    expect(s.required).toEqual(expect.arrayContaining(["contractVersion", "obligations"]));
    // A property that happens to share a keyword's name is kept.
    expect(responseSchema({ type: "object", properties: { pattern: { type: "string", maxLength: 3 } } })).toEqual({ type: "object", properties: { pattern: { type: "string" } } });
  });

  it("reports a missing usage block as unknown, never estimated", async () => {
    const { fetchImpl } = reply(200, ok(JSON.stringify(empty), "STOP", null));
    expect((await geminiExtract("m", req(), fetchImpl)).usage).toBeNull();
  });

  it("marks a cut-off answer as truncated and returns the text for validation to reject", async () => {
    const { fetchImpl } = reply(200, ok('{"contractVersion":"1.0.0","obligations":[{"id":', "MAX_TOKENS"));
    const res = await geminiExtract("m", req(), fetchImpl);
    expect(res.finishReason).toBe("length");
    expect(typeof res.output).toBe("string");
    expect(res.usage?.outputTokens).toBe(100);
  });

  it("treats safety and recitation blocks as refusals", async () => {
    for (const finish of ["SAFETY", "RECITATION", "PROHIBITED_CONTENT"]) {
      const { fetchImpl } = reply(200, ok("", finish));
      expect((await geminiExtract("m", req(), fetchImpl)).finishReason).toBe("refused");
    }
    const { fetchImpl } = reply(200, { promptFeedback: { blockReason: "SAFETY" }, usageMetadata: { promptTokenCount: 10 } });
    expect((await geminiExtract("m", req(), fetchImpl)).finishReason).toBe("refused");
  });

  it("maps 429 to a retryable rate limit with the server's delay", async () => {
    const header = await failure(geminiExtract("m", req(), reply(429, { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota" } }, { "retry-after": "7" }).fetchImpl));
    expect([header.kind, header.retryable, header.retryAfterMs]).toEqual(["rate_limited", true, 7000]);
    const info = await failure(geminiExtract("m", req(), reply(429, { error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "13s" }] } }).fetchImpl));
    expect(info.retryAfterMs).toBe(13000);
  });

  it("retries server errors and not rejected requests or credentials", async () => {
    const e503 = await failure(geminiExtract("m", req(), reply(503, { error: { code: 503, status: "UNAVAILABLE", message: "overloaded" } }).fetchImpl));
    expect([e503.kind, e503.retryable]).toEqual(["unavailable", true]);
    const e400 = await failure(geminiExtract("m", req(), reply(400, { error: { code: 400, status: "INVALID_ARGUMENT", message: "bad schema; key AIzaSyFAKEFAKEFAKEFAKE123" } }).fetchImpl));
    expect([e400.kind, e400.retryable]).toEqual(["invalid_request", false]);
    expect(e400.message).not.toContain("AIza");
    const e403 = await failure(geminiExtract("m", req(), reply(403, { error: { code: 403, status: "PERMISSION_DENIED" } }).fetchImpl));
    expect([e403.kind, e403.retryable]).toEqual(["unauthorized", false]);
  });

  it("maps an aborted request to a retryable timeout, and a network failure to unavailable", async () => {
    const ac = new AbortController();
    ac.abort();
    const aborting = (async () => {
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    }) as unknown as typeof fetch;
    const t = await failure(geminiExtract("m", req({ signal: ac.signal }), aborting));
    expect([t.kind, t.retryable]).toEqual(["timeout", true]);
    const offline = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const n = await failure(geminiExtract("m", req(), offline));
    expect([n.kind, n.retryable]).toEqual(["unavailable", true]);
  });

  it("takes the thinking level from GEMINI_THINKING_LEVEL and refuses an unknown one", async () => {
    process.env.GEMINI_THINKING_LEVEL = "medium";
    const { fetchImpl, calls } = reply(200, ok(JSON.stringify(empty)));
    await geminiExtract("m", req(), fetchImpl);
    expect(JSON.parse(String(calls[0].init.body)).generationConfig.thinkingConfig).toEqual({ thinkingLevel: "medium" });
    process.env.GEMINI_THINKING_LEVEL = "minimal";
    const e = await failure(geminiExtract("m", req(), reply(200, ok("{}")).fetchImpl));
    expect([e.kind, e.retryable]).toEqual(["invalid_request", false]);
    delete process.env.GEMINI_THINKING_LEVEL;
  });

  it("refuses to run without a key", async () => {
    delete process.env.GEMINI_API_KEY;
    const e = await failure(geminiExtract("m", req(), reply(200, ok("{}")).fetchImpl));
    expect([e.kind, e.retryable]).toEqual(["unauthorized", false]);
  });

  it("is registered but stays off until the owner turns it on", () => {
    expect(semanticStatus(semanticConfig({})).reason).toBe("disabled");
    expect(semanticStatus(semanticConfig({ SEMANTIC_EXTRACTION_ENABLED: "true", SEMANTIC_PROVIDER: "gemini" })).reason).toBe("no_model");
    expect(semanticStatus(semanticConfig({ SEMANTIC_EXTRACTION_ENABLED: "true", SEMANTIC_PROVIDER: "gemini", SEMANTIC_MODEL: "gemini-x" })).available).toBe(true);
  });
});
