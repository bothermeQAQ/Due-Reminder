/**
 * Entry points the rest of the server uses. Provider adapters are registered on first use, so a
 * status check anywhere sees the same providers as the code that runs extraction.
 */
import { loadProviders } from "./providers";
import { semanticConfig, semanticProvider as providerFor, semanticStatus as statusFor, type SemanticConfig, type SemanticProvider, type SemanticStatus } from "./provider";

export { semanticConfig };

export function semanticStatus(config: SemanticConfig = semanticConfig()): SemanticStatus {
  loadProviders();
  return statusFor(config);
}

export function semanticProvider(config: SemanticConfig = semanticConfig()): SemanticProvider | null {
  loadProviders();
  return providerFor(config);
}
