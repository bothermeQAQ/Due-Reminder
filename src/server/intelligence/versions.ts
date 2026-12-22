/**
 * Versions of everything that shapes an extraction result. Each one is part of the extraction cache
 * key (semanticCacheKey in service.ts): bump the version when its behaviour changes, and stored results made by
 * the old version stop being reused. Old results are never rewritten.
 */

/** The semantic extraction contract (contract.ts): the shape a provider must return. */
export const CONTRACT_VERSION = "1.0.0";

/** The instructions given to a provider (instructions.ts). */
export const INSTRUCTIONS_VERSION = "1.2.0";

/** Normalisation, chunking, validation, materialisation and reconciliation (context.ts, validate.ts, materialize.ts, identity.ts, merge.ts), and how entries are read and stored (core/normalize.ts, engine/ingest.ts). */
export const PROCESSING_VERSION = "1.6.1";

/** The deterministic rule extractor (core/extract.ts, core/series.ts). */
export const RULES_VERSION = "2.4.2";
