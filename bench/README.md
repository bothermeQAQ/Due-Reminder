# Deadline extraction benchmark

Real course sources, stored as snapshots and labeled by hand, replayed offline through the extractor.
Results and their interpretation: [RESULTS.md](RESULTS.md).

```bash
npm run bench                                         # this checkout → bench/results/current.json
npm run bench -- --label v2 --verbose                 # item by item
npm run bench -- --root <other checkout> --label old  # e.g. a git worktree of an older commit
npm run bench -- --report baseline,v2                 # markdown tables from saved results
npm run bench -- --semantic --label <provider-model>  # also read each case with the configured AI provider
npm run bench -- --semantic --case a,b --max-cost 1   # some cases; start no reading after $1 is spent
npm run bench -- --replay <dir> --label <label>       # readings saved with --dump, through this checkout's code
```

By default: no network, no AI provider, no database. Scoring always uses this checkout's scorer, so
two checkouts are compared on the same terms.

`--semantic` sends every snapshot to the provider configured in the environment (`SEMANTIC_*`, see
[AI_PROVIDER_INTEGRATION.md](../docs/AI_PROVIDER_INTEGRATION.md)) through the production path:
chunking, orchestration, validation, materialization, and reconciliation with the rule-based result. It
costs money and shares course material with that provider, so it runs only when asked. Without a
configured provider it reports the semantic results as pending and scores the rules alone; the test
mock is never measured. A reading that fails adds nothing, as in production, and is listed as failed.
Token counts are recorded only as the provider reports them, cost only when prices are configured. A
measured run scores the provider's reading alone as well as merged with the rules, and records
tokens (thinking included), cost, time and what validation dropped. `--dump <dir>` writes each
reading to a folder outside the repository: the provider's answer before validation, and what
validation kept. `--replay <dir>` runs those answers again through this checkout's validation,
materialization and reconciliation, with no request: it measures the code after the provider on
the provider's earlier output. Recordings made before the answer was kept hold only the validated
reading, so they can't show a change to what validation keeps.

## Cases

Each `bench/cases/<id>/` holds:

- `source.json`: the parsed documents (headings, lists, table rows, PDF text) exactly as a sync or
  upload reads them. Saved with `npm run bench:snapshot -- <id> <url>`, public sources only.
- `truth.json`: the obligations a student must track, labeled by hand from the snapshot, plus
  metadata: split (`dev` or `heldout`), source type, discipline, difficulty, and the term (dates for
  held-out schools are approximate and only fix the year and week numbers).
- `semantic-fixture.json` (DSC 190 only): a hand-written provider output, used to test validation,
  materialization and the merge downstream of a provider. Simulated; never a measure of a model.
  It is left out of runs where a configured provider reads the cases.

Truth items carry a title and aliases, a local date (`null` when the source leaves it open), a time
(`null` when none is stated), an optional window, and a requirement (required, optional, conditional).
`ignore` lists items whose labeling is a judgment call (a lab session with nothing due, a tentative
event); they count neither for nor against. Everything else produced that isn't an obligation is a
false positive: lectures, holidays, review sessions, instructions.

## Protocol

- `dev` cases may be used while developing the extractor. `heldout` cases are labeled before any
  extractor runs on them and are run once.
- A fix prompted by a held-out result moves that case to `dev`, and the change is disclosed in
  RESULTS.md with the first-run numbers.
- The same holds for `--semantic`: the first reading of the held-out cases by a provider and model is
  the result. Instructions or validation changed because of it move the affected cases to `dev`.
- Never hardcode a course: fixes must be general (no course codes, titles or URLs in the extractor).

## Metrics

| Metric | Meaning |
|---|---|
| Found | Labeled obligations the extractor produced (one-to-one title matching) |
| Required found | The same, for required obligations only |
| Precision | Produced items that are obligations (ignored items excluded) |
| Right date | Dated obligations produced with the correct local day |
| Right time | Obligations with a stated time produced with the correct day and time |
| Wrong date | Found, but on a different day |
| Invented time | A time the source doesn't state, presented as stated |
| Invented date | A specific day for an obligation the source leaves open |
| Optional/conditional marked | Optional or conditional obligations found and marked as such |
| Confident errors | Wrong or invented dates and times, unmarked optional work, and non-obligations, on items the app would add without Review (required, and structured or with a day and confidence ≥ 0.8; a reading's item counts like any other) |
| Added without Review | Share of produced items the app would add at once rather than ask about (missing in results saved before 1.2) |

Matching: titles are normalized; item numbers must agree; an item with a number on one side only
("Midterm" vs "Midterm 1") matches within 3 days; aliases cover the source's own wording. A week
given as Monday–Friday or Monday–Sunday is the same window.
