# AI provider integration

No AI provider is integrated. Semantic extraction is off in every environment, and the rule-based
extractor does all the work. Choosing a provider and a model is the owner's decision; this document
describes what is ready for it and what connecting one involves. How the engine works:
[DEADLINE_ENGINE.md](DEADLINE_ENGINE.md).

## What a provider does, and what it never does

For each chunk of a source, the provider receives:

- the versioned instructions (`instructions.ts`);
- the course context: course code and name when known, the term's dates and holidays, the time zone;
- the source text of that chunk, fenced between random boundary markers and marked untrusted;
- the JSON Schema of the extraction contract (`contract.ts`) and an output token limit.

It returns JSON in that contract, the token usage it reports, and the model it used.

It never computes a date, never writes to the database, never sees an account, and never acts:
there are no tools or functions for it to call. Its output is validated against the source
(`validate.ts`), dated by deterministic code (`materialize.ts`), capped at 0.6 confidence, and every
item goes through Review.

**What is sent**, only for a student who turned on AI help in Settings: the text of syllabi they
upload or paste, and of public course pages and repositories they follow. Emails they upload or
paste need a second permission; automatic Gmail sync never uses it. **Never sent:** the student's
name, email address or account, their other tasks, Canvas or Gradescope data, calendar files and
spreadsheets, private links (shared sheets and documents, links with keys), or anything from the
sample workspace.

## Configuration

Server-side environment variables only (`semanticConfig` in `src/server/intelligence/provider.ts`).

| Variable | Default | Meaning |
|---|---|---|
| `SEMANTIC_EXTRACTION_ENABLED` | `false` | Master switch; anything but `true` is off |
| `SEMANTIC_PROVIDER` | none | Name of a registered adapter |
| `SEMANTIC_MODEL` | none | Model identifier passed to the adapter. There is no default model |
| `SEMANTIC_SERVICE_LABEL` | none | Service name in the Settings consent text ("… is sent to *label* to find dates") |
| `SEMANTIC_TIMEOUT_MS` | 60000 | Per request |
| `SEMANTIC_MAX_ATTEMPTS` | 3 (1–5) | Attempts per chunk for retryable errors |
| `SEMANTIC_MAX_CHUNK_CHARS` | 24000 (min 2000) | Chunk size; documents split along headings and tables |
| `SEMANTIC_MAX_SOURCE_CHARS` | 400000 | A larger source is skipped, never cut |
| `SEMANTIC_MAX_OUTPUT_TOKENS` | 8000 | Per request |
| `SEMANTIC_MAX_TOKENS_PER_RUN` | 250000 | Checked before the first request (worst case) and after each one |
| `SEMANTIC_DAILY_TOKEN_BUDGET` | 2000000 | All runs since 00:00 UTC, checked before a run starts |
| `SEMANTIC_REQUESTS_PER_MINUTE` | 20 | Per server process |
| `SEMANTIC_PRICE_INPUT_PER_MTOK`, `SEMANTIC_PRICE_OUTPUT_PER_MTOK` | none | USD per million tokens, from the provider's own price list. Unset: cost is recorded as unknown |
| `SEMANTIC_DAILY_COST_LIMIT_USD` | none | Optional; needs both prices |
| `SEMANTIC_ALLOW_MOCK` | none | Development and tests only; the mock is refused in production whatever this says |
| Provider credentials | none | Named and read by the adapter itself (for example `<PROVIDER>_API_KEY`) |

`semanticStatus()` reports why semantic extraction is unavailable: `disabled`, `no_provider`,
`unknown_provider`, `no_model` or `mock_not_allowed`. Settings shows the AI switches only when it is
available.

Budgets count only usage the provider reports. If a provider reports none, tokens and cost are
recorded as unknown (never estimated) and the token budgets cannot hold it back; the per-run
worst-case check still applies.

## Writing an adapter

1. Add `src/server/intelligence/providers/<name>.ts` implementing `SemanticProvider`
   (`provider.ts`):

   ```ts
   import { ProviderError, registerSemanticProvider, type SemanticProvider } from "../provider";

   export function register<Name>(): void {
     registerSemanticProvider("<name>", (config) => {
       const provider: SemanticProvider = {
         name: "<name>",
         model: config.model,
         async extract(req) {
           const key = process.env.<NAME>_API_KEY; // read here, server-side only
           if (!key) throw new ProviderError("unauthorized", "<NAME>_API_KEY is not set.", false);
           // Send req.instructions as the instructions, req.input as the content, req.schema
           // (named req.schemaName) as the structured-output schema, req.maxOutputTokens, and pass
           // req.signal to the HTTP request so timeouts and cancellation abort it.
           // Map failures to ProviderError (table below).
           // Return { output, usage, model, finishReason }.
         },
       };
       return provider;
     });
   }
   ```

2. Call it from `loadProviders()` in `providers/index.ts`. Registering is harmless: nothing runs
   until the owner sets the variables above.
3. Prefer plain `fetch`. If a vendor SDK is used, import it only in this file: the rest of the
   engine stays provider-independent, and nothing here may reach the browser or the iOS app.
4. Test with recorded responses, never live calls: valid output, refusal, truncation, 429 with
   Retry-After, 5xx, timeout, missing usage.

**Response.** `output` is the parsed JSON (or its text). `usage` is exactly what the provider
reports (`inputTokens`, `outputTokens`, `cachedInputTokens` when given), or `null`. `model` is the
identifier the provider says it used. `finishReason`: `complete`, `length` (output cut off: the
result is checked as truncated), `refused`, or `other`.

**Errors.**

| Situation | `kind` | `retryable` |
|---|---|---|
| Timeout or aborted request | `timeout` | yes |
| Rate limited (429) | `rate_limited` | yes, with `retryAfterMs` from Retry-After |
| Overloaded, 5xx, network failure | `unavailable` | yes |
| Rejected request (400, schema not accepted) | `invalid_request` | no |
| Missing or rejected credentials (401, 403) | `unauthorized` | no |
| Safety refusal | `refused` | no |
| Output that isn't JSON | `output_invalid` | yes |

Within a run, retryable errors are retried with backoff up to `SEMANTIC_MAX_ATTEMPTS` per chunk. A
failed run is retried by the queue (5 minutes, doubling, at most 4 attempts); a run that still fails,
or is skipped for its size or a budget, is tried again after 24 hours, never sooner.

**Never** log request or response bodies (they contain course material and possibly email text),
keys, or authorization headers; error messages must not contain them either.

## Before turning it on in production

1. **Agreement.** Confirm the provider's terms for this use: whether inputs are retained or used for
   training, for how long, and where they are processed.
2. **Disclosure.** Set `SEMANTIC_SERVICE_LABEL`. Check that the privacy policy (`src/app/privacy`)
   and the consent text in Settings (web and iOS) still describe what is sent.
3. **Measure.** Configure the provider in development and run
   `npm run bench -- --semantic --label <provider-model>`. The first reading of the held-out cases is
   the result; report it as measured, with the provider, model, date, and the token usage it
   reported. Compare it with the rule-based run in `bench/results/v2.json`.
4. **Accept** only if, on the held-out cases: no confident errors; found and required found at least
   the rule-based numbers; wrong and invented dates and times no higher; optional and conditional
   work marked. Look at the items validation dropped (`result.dropped`, `result.issues` on each run).
5. **Budgets.** Set prices from the provider's own price list, a daily cost limit, and token budgets
   that fit it.
6. **Enable.** Set the variables on the server (Render environment, never in the repository) and
   redeploy. Students then see the AI switch in Settings; it is off for everyone until they turn it on.
7. **Watch** `extraction_runs`: status and `error_kind`, retries, usage, and `result.issues`.

Turning it on reads nothing retroactively: uploads are read only when they are imported, and a
public source is read on the next sync of a student who turned AI help on.

## Rollback

Set `SEMANTIC_EXTRACTION_ENABLED=false` and redeploy. No new requests are made, queued runs stay
pending, and the switches disappear from Settings. Items an earlier reading added stay as they are
(they are not removed because the reading stopped). Changing `SEMANTIC_MODEL` or `SEMANTIC_PROVIDER`
starts new runs (both are part of the cache key) and never rewrites old ones.

## Security checklist

- [ ] Credentials only in server environment variables; never `NEXT_PUBLIC_*`, never in the iOS
      app, the repository, logs, the database or error messages.
- [ ] No request or response bodies in logs.
- [ ] HTTPS only, with the timeout and abort signal passed through.
- [ ] No tools, functions or browsing enabled for the model.
- [ ] The mock stays unregistered in production (`loadProviders` and `semanticStatus` both refuse it).
- [ ] `npm test` passes, including `tests/unit/semantic.test.ts` and the adapter's own tests.

## Ready for AI Provider Integration

| | |
|---|---|
| Provider | |
| Model | |
| Price per million tokens (input / output) | |
| Data retention and training terms reviewed | |
| Benchmark run (`bench/results/<label>.json`) | |
| Enabled in production on | |

Ready now: the provider interface and registry, configuration, the versioned contract and
instructions, chunking without truncation, orchestration (timeouts, retries, rate limit, budgets,
usage and cost accounting), validation, materialization, the merge with the rule-based result,
shared reading of public sources, the job queue with leases and retries, caching, consent and
disclosure, retention, the test-only mock, and the measured benchmark mode.

Left for the owner: choosing the provider and the model, the adapter, its credentials, prices and
budgets, the provider's data terms, and the benchmark run that decides whether to turn it on.
