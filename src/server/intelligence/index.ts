/**
 * Entry points the rest of the server uses. Provider adapters are registered on first use, so a
 * status check anywhere sees the same providers as the code that runs extraction.
 */
import { loadProviders } from "./providers";
import { semanticConfig, semanticProvider as providerFor, semanticStatus as statusFor, type SemanticConfig, type SemanticProvider, type SemanticStatus } from "./provider";

export { semanticConfig };

export function semanticStatus(config: SemanticConfig = semanticConfig()): SemanticStatus {
  loadProviders();
  const status = statusFor(config);
  if (status.available && config.provider === "gemini") {
    if (!process.env.GEMINI_API_KEY?.trim()) return { ...status, available: false, reason: "no_key" };
    if (config.production && (config.dailyCostLimitUsd == null || !config.priceInputPerMTok || !config.priceOutputPerMTok)) {
      return { ...status, available: false, reason: "no_budget" };
    }
  }
  return status;
}

export function semanticProvider(config: SemanticConfig = semanticConfig()): SemanticProvider | null {
  loadProviders();
  return semanticStatus(config).available ? providerFor(config) : null;
}
