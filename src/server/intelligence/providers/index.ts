/**
 * Where provider adapters are registered. None is registered: choosing a provider and a model is
 * the owner's decision (docs/AI_PROVIDER_INTEGRATION.md). An adapter is a module that calls
 * registerSemanticProvider("<name>", (config) => adapter) and is imported here.
 *
 * The test-only mock is registered only outside production, and only when SEMANTIC_ALLOW_MOCK=true.
 * It returns an empty result unless a test scripts it.
 */
import { registerMockProvider } from "../mock-provider";
import { registeredProviders } from "../provider";

let loaded = false;

export function loadProviders(env: Record<string, string | undefined> = process.env): void {
  if (loaded) return;
  loaded = true;
  // A mock a test already registered (with its script) is kept.
  if (env.NODE_ENV !== "production" && env.SEMANTIC_ALLOW_MOCK === "true" && !registeredProviders().includes("mock")) registerMockProvider();
}
