/**
 * Test-only provider. It returns scripted responses so tests can exercise every path of the
 * semantic pipeline (valid output, invalid output, missing evidence, partial results, ambiguity,
 * timeouts, rate limits, retryable and permanent failures, token usage) without any network call.
 *
 * It never invents obligations: with no script it returns an empty result. It refuses to run in
 * production, and the registry refuses to select it there (provider.ts). Results it produces are
 * simulated and must never be reported as model accuracy.
 */
import { CONTRACT_VERSION } from "./versions";
import { ProviderError, registerSemanticProvider, type SemanticProvider, type SemanticRequest, type SemanticResponse, type TokenUsage } from "./provider";

export type MockStep =
  | { kind: "success"; output: unknown | ((req: SemanticRequest) => unknown); usage?: TokenUsage | null; model?: string; delayMs?: number }
  | { kind: "raw"; text: string; usage?: TokenUsage | null }
  | { kind: "timeout" }
  | { kind: "rate_limited"; retryAfterMs?: number }
  | { kind: "unavailable" }
  | { kind: "error"; retryable: boolean; message?: string }
  | { kind: "refused" }
  | { kind: "truncated"; output: unknown };

export interface MockScript {
  /** Steps used in order, one per request; the last repeats. */
  steps: MockStep[];
}

export class MockSemanticProvider implements SemanticProvider {
  readonly name = "mock";
  readonly requests: SemanticRequest[] = [];
  private i = 0;
  constructor(
    private script: MockScript = { steps: [{ kind: "success", output: { contractVersion: CONTRACT_VERSION, obligations: [] } }] },
    readonly model: string | null = "mock-model",
  ) {}

  async extract(req: SemanticRequest): Promise<SemanticResponse> {
    if (process.env.NODE_ENV === "production") throw new ProviderError("invalid_request", "The mock provider cannot run in production.", false);
    this.requests.push(req);
    const step = this.script.steps[Math.min(this.i++, this.script.steps.length - 1)];
    const usage = (u?: TokenUsage | null) => (u === undefined ? { inputTokens: Math.ceil(req.input.length / 4), outputTokens: 200 } : u);
    switch (step.kind) {
      case "success":
        if (step.delayMs) await sleep(step.delayMs, req.signal);
        return { output: typeof step.output === "function" ? (step.output as (r: SemanticRequest) => unknown)(req) : step.output, usage: usage(step.usage), model: step.model ?? this.model, finishReason: "complete" };
      case "raw":
        return { output: step.text, usage: usage(step.usage), model: this.model, finishReason: "complete" };
      case "truncated":
        return { output: step.output, usage: usage(), model: this.model, finishReason: "length" };
      case "timeout":
        await sleep(10 * 60_000, req.signal);
        throw new ProviderError("timeout", "Mock never answered.", true);
      case "rate_limited":
        throw new ProviderError("rate_limited", "Mock rate limit.", true, step.retryAfterMs);
      case "unavailable":
        throw new ProviderError("unavailable", "Mock service unavailable.", true);
      case "refused":
        throw new ProviderError("refused", "Mock refused the request.", false);
      case "error":
        throw new ProviderError("other", step.message ?? "Mock error.", step.retryable);
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new ProviderError("timeout", "Aborted.", true));
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new ProviderError("timeout", "The request timed out.", true));
    }, { once: true });
  });
}

/** Registers the mock under the name "mock". Tests pass a script; a bare registration returns empty results. */
export function registerMockProvider(script?: MockScript): MockSemanticProvider {
  const provider = new MockSemanticProvider(script);
  registerSemanticProvider("mock", () => provider);
  return provider;
}
