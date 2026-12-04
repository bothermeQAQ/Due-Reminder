/**
 * Where provider adapters are registered (docs/AI_PROVIDER_INTEGRATION.md). Registering is harmless:
 * nothing runs until SEMANTIC_EXTRACTION_ENABLED, SEMANTIC_PROVIDER and SEMANTIC_MODEL are set.
 *
 * The test-only mock is registered only outside production, and only when SEMANTIC_ALLOW_MOCK=true.
 * It returns an empty result unless a test scripts it.
 */
import { registerMockProvider } from "../mock-provider";
import { registeredProviders } from "../provider";
import { registerGemini } from "./gemini";

let loaded = false;

export function loadProviders(env: Record<string, string | undefined> = process.env): void {
  if (loaded) return;
  loaded = true;
  registerGemini();
  // A mock a test already registered (with its script) is kept.
  if (env.NODE_ENV !== "production" && env.SEMANTIC_ALLOW_MOCK === "true" && !registeredProviders().includes("mock")) registerMockProvider();
}
