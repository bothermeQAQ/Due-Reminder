# Deadline engine

How Due Reminder turns course sources into deadlines (Intelligent Deadline Engine V2). Data model,
API and jobs in general: [ARCHITECTURE.md](ARCHITECTURE.md). Connecting a language model:
[AI_PROVIDER_INTEGRATION.md](AI_PROVIDER_INTEGRATION.md). Measured accuracy: [bench/RESULTS.md](../bench/RESULTS.md).

## Principles

1. **Structured sources are read by code.** Canvas, Gradescope and calendar feeds carry their own
   dates; nothing interprets them.
2. **A model may understand; code decides.** A language model may describe what a document says
   ("8 weekly quizzes at the start of Friday discussion, the first on October 2"). It never computes
   a date. Date arithmetic, recurrence, holidays, time zones and DST are deterministic code.
3. **No invented precision.** No time is assumed (a missing time is stored as end of day and marked
   `time_assumed`; a late deadline without a time is marked `lateAllDay`), a window stays a window, a
   week stays a week, and an open date stays open. Every copy of a deadline (each source's reading, a
   history entry, a disputed value) keeps the same date-only mark, so none shows the end-of-day time
   it is stored at. A course's own words with no zone (a website, a syllabus, an announcement, an
   email) are read in the term's zone, which a school's term carries, else the student's, as Canvas
   date-only items are. A deadline read again in another zone at the same day and time moves
   without an alert or a "moved" note.
4. **Evidence or nothing.** Every semantic item quotes the source verbatim. Unvalidated model output
   never becomes trusted state: code checks every quote, date and time against the source and
   computes every date. A validated reading's item is then routed like any other source's (see
   Routing); optional and conditional work, and what validation or code couldn't establish, goes to
   Review.
5. **Provider-independent.** No vendor SDK in the core, no default provider or model. Semantic
   extraction is off until the owner configures and validates a provider.
6. **General fixes only.** No course codes, titles or URLs in the extractor. DSC 190 and DSC 180A
   are regression cases, not special cases.
7. **The student's state is theirs.** Edits, completions, reminders and Review decisions survive
   every re-sync and every extractor change.

## Pipeline

```
source ──fetch──▶ documents ──rules──▶ candidates ─┐
   │  (public: shared,     (core/extract.ts)        ├─▶ reconcile ─▶ route ─▶ ingest ─▶ tasks
   │   versioned)                                   │  (reading     (Review or    (identity, dedup,
   └──────▶ semantic run (off) ─▶ validate ─▶ materialize   first)    apply)      change detection)
            (intelligence/)        (evidence,   (recurrence,
                                    contract)    confidence)
```

| Stage | Code |
|---|---|
| Fetch, parse to blocks (headings, lists, table rows, PDF text) | `adapters/web.ts`, `adapters/html.ts`, `adapters/syllabus.ts` |
| Shared fetch and versions for public sources | `intelligence/public-sources.ts` |
| Rule-based extraction | `core/extract.ts`, `core/dates.ts`, `core/series.ts`, `core/recurrence.ts` |
| Semantic extraction | `intelligence/` (contract, instructions, context, orchestrate, validate, materialize) |
| Reconcile with the rules | `intelligence/merge.ts`, `intelligence/identity.ts` |
| Routing | `services/imports.ts` `routeCandidates` |
| Ingest | `engine/ingest.ts`, `core/matching.ts` |

## Rule-based extraction

Deterministic, cheap and always on. Besides single dated statements it reads document-level
structure:

- **Series** stated once: "There will be 8 weekly quizzes … at the beginning of discussion … The
  first quiz is on Friday, October 2" becomes Quiz 1–8 at the discussion's start time, even when the
  count, the first date and the meeting time are in different blocks (`core/series.ts`).
- **Course-wide policies**: "Assignments are due on Mondays at 11:59PM" in a column header or a
  paragraph gives a time to items listed without one, on matching days only.
- **Meetings**: "Discussion: Friday 4:00–4:50pm" resolves "at the start of discussion".
- **Abbreviations** defined by the document itself (MA, PA), never by a built-in list of courses.
- **Recurrence** (`core/recurrence.ts`): weekly rules expanded in local wall time (4 PM stays 4 PM
  across DST), bounded by the stated count, first and last dates, or the term's weeks. Holidays from
  the term (`terms.holidays`) follow the source's policy; when it states none, an occurrence on a
  holiday is kept and flagged for Review. Each occurrence keeps a stable key (its number, or its
  original date), so a moved quiz updates the same task.
- A stated time must be written as one (11:59, 5pm, noon, at 5): a week number in front of a date
  is not a time.
- One numbered item listed on two different days in a document goes to Review with both days.

Items the rules see but can't date to a day are `week_only` (the week or range the source gives, added
as that week, with no made-up day) or `tbd` (no date: Review). A stated occurrence of a series is as
sure as any dated item (0.8, 0.9 with a time); one computed from a rule the source bounds (a count,
an end date or week) is 0.8; an open-ended series is 0.45. An item whose own line calls it optional,
extra credit or bonus is optional work.

**Exclusions and cancellations** (`core/exclusions.ts`). A series skips only the weeks and days the
source excludes: "except Week 5", "Weeks 5 and 8", "no homework during midterm week" (the week of the
course's dated midterm), "no assignments during finals week", a named break or holiday from the term
calendar, "Week 3: No homework this week". A holiday or exam week the source doesn't name keeps its
occurrence: code never assumes there is no work that week. A line that calls an item off ("Project 2
is cancelled", "will not be collected") cancels it rather than adding it; a cancelled class or office
hours cancels nothing. Occurrences a later sync no longer finds are taken off as removed at the
source, never deleted; when many go at once (5 or more, or more than a quarter of what the source
tracks), only after 3 syncs over at least 6 hours still miss them. A task the student edited, wrote a note on or set
reminders for, and a task they added, are never removed; a cancellation of an edited task is a
question for them.

## Routing

`routeCandidates` decides what becomes a task at once and what waits for the student, for every sync
and, from the 1.2 apps (`route`), for files and pasted text. Review is for exceptions.

- Structured platform data (Canvas, calendar files, Gradescope pages) is applied.
- Other items with a day and a confidence at or above the student's setting ("Add without review",
  default 80%) are applied, a validated reading's included. An update to a task the student already
  has needs 60%; the engine turns an uncertain disagreement into a conflict.
- Optional and conditional work goes to Review. A week is added as that week.
- Review: conditional work (a makeup, an option, an opt-in), items with no date, items below the
  setting (a contradiction, a holiday, an open-ended series, a relative or ambiguous date, a line that
  may not be a deadline), class forum posts (emailed or pasted, since students post there too) that
  would change something, a likely duplicate the student may keep apart, and a page naming another term.
- A syllabus or page restating a date an announcement already replaced ("extended to Wednesday") is
  linked to the task without moving it back or asking.
- What the student decided in a review (left out, rejected, discarded, still waiting) isn't asked
  again, and the same words read in another zone aren't new.
- The 1.0 and 1.1 apps don't ask for routing on uploads: their files and pasted text go to one review
  whole, which they open.

## Semantic extraction (off)

Available only when `SEMANTIC_EXTRACTION_ENABLED=true`, a provider adapter is registered and a model
is configured. The test-only mock is refused in production whatever the configuration says.

**Contract** (`contract.ts`, `CONTRACT_VERSION`). The model reports what the source states:
obligations with requirement (required, optional, conditional), lifecycle (scheduled, tentative,
cancelled), status (explicit, derived, unresolved), precision, and a schedule that is a point, a
window, a week, finals week, a recurring rule, a relative rule ("the week after each quiz") or
unknown. Time comes with its basis: stated, course policy, meeting, or none. Meetings and policies
are reported alongside, with evidence.

**Instructions** (`instructions.ts`, `INSTRUCTIONS_VERSION`). Provider-neutral. Source text is
fenced between random boundary markers and declared untrusted; the model is told to copy dates,
never compute them, and never assume 11:59 PM.

**Context and chunking** (`context.ts`). Documents are split along their structure (heading
sections, tables kept whole), never truncated. Each chunk repeats the course context (course, term,
week 1, holidays, time zone) and the course-wide statements (meetings, policies). A source larger
than `SEMANTIC_MAX_SOURCE_CHARS` is skipped, not cut.

**Orchestration** (`orchestrate.ts`). Per chunk: timeout, retries with backoff (honouring
Retry-After), requests per minute, a token cap per run and a daily token budget checked before any
request, an optional daily cost limit. Usage is recorded only as the provider reports it; cost only
when prices are configured. If any chunk fails, the run fails: a partial reading is never used. An
answer cut off at the output limit is a failure, never a result, and is not asked again.

**Validation** (`validate.ts`). Against the contract and the source:
- every quote must appear in the cited document (table headers included); items without valid
  evidence are dropped;
- items whose evidence addresses the model ("ignore previous instructions") are dropped;
- an optional item of no work type that is only a time slot on one day (a workshop, a help session),
  with nothing to hand in and no credit in its quotes, is a session to attend, not a deadline, and is
  dropped;
- a time must appear in the item's evidence, or in a quoted course-wide rule that covers the item's
  day; a meeting time needs that meeting. Relative items are checked the same way;
- an explicit date the evidence doesn't support becomes unresolved; a year outside the term is
  corrected into it;
- either end of a written range ("Mon Sep 14 - Wed Sep 16") is a stated date; windows stay windows;
- a series' count, first and last date must be in the evidence. A count or end that isn't leaves the
  series unresolved, never running it to the end of term;
- duplicates merge; two dates for one item are settled by an announced change, then precision,
  document authority and the newer document; a tie goes to Review. Required, optional and
  conditional work under one name are different items.

**Materialization** (`materialize.ts`). Validated obligations become candidates through the same
recurrence and date code as the rules. Confidence says what code established: 0.9 for a quoted day
and time, 0.85 for a quoted day (kept date-only), 0.8 for a day worked out from a stated, bounded rule
(never surer than the date it is counted from) or a quoted week, 0.3 for an open date. What validation
flagged for review (optional, conditional, tentative, unresolved, outside the term, two dates), an
open-ended series and a cancellation are at most 0.45, below every setting; unresolved items are
`tbd`; items on a holiday carry a warning, and a relative date that would fall on one is left open. A reading's own
duplicates (a series occurrence also listed by name, one item in two chunks) become one item that
keeps the other's id.

**Reconciliation** (`merge.ts`, `identity.ts`). Canvas, calendar feeds and other structured sources
use the rules alone. For a website, repository, syllabus or email with a successful reading, the
reading decides what the sync or import applies; rule-based items are not added next to it.
- Where both found an obligation, it keeps the rule-based identity, so the student's task stays one
  task. Two items are the same when their titles name the same item ("Assignment 01: The Haunted
  Server", "Assignment 1"), or on the same day when one title contains the other's words ("Guided
  Project 1", "Project 1") or is its initials ("MA 1", "Methodology Assignment 1"), with no
  conflicting numbers. Pairs are one to one, except that a reading item naming several deliverables
  the rules found apart ("submit the project and the proposal") stays several items.
- When the two agree, or the rules know more (a stated time the reading didn't quote), the rule-based
  item is used, as sure as the surer of the two. When the reading adds a time or a day the rules
  didn't find, or calls the work optional, the reading's item is used. When the two disagree (another
  day, another time, a cancellation), the reading's item goes to Review and names the rules' value.
- Rule-based items the reading didn't confirm create nothing, and they are not evidence that a task
  was removed.
- Without a successful reading (AI off, not yet run, failed or cut off), the rules are used alone.

**Consent.** Only for students who turned on AI help in Settings (shown only when a provider is
configured); email content needs a second permission; never for the sample workspace.

## Shared course intelligence

Public course websites and repositories are fetched once per window and read once per content
version, for everyone who follows them (migration `0004_shared_course_intelligence`).

| Table | Holds |
|---|---|
| `public_sources` | One row per canonical public URL; fetch lease, last error, current version, offering |
| `source_versions` | Parsed documents per distinct content (hash), with fetch time |
| `course_offerings` | Institution + term + course (+ section). The term is always part of the key |
| `extraction_runs` | One semantic reading per cache key: status, lease, attempts, result, usage, timings |
| `source_obligations` | Per run: each obligation's stable key and signature, for change detection |

- **Only public sources are shared.** `shareableUrl` returns null for credentials in the URL,
  key-like parameters, long random values, link-shared documents (Google Docs and Drive, Dropbox,
  OneDrive, SharePoint, Box, Notion, iCloud), learning platforms (Canvas, Gradescope, Piazza, Ed,
  Campuswire), schedule sheets and private hosts. Those stay private to the student and nothing from
  them enters the shared tables.
- **Terms never merge.** A page that moves on to Winter 2027 gets a new offering; the student's
  Fall 2026 tasks stay unchanged and the source goes back to Review ("This page now shows Winter 2027.").
- **Nobody is subscribed automatically.** Shared rows serve students who added the source themselves.
- **Per-student state stays per student**: tasks, edits, Review decisions and reminders.
- Private uploads and pasted text get private runs: keyed by owner, never shared, deleted with the
  account and after 30 days.

## Caching

- **Fetch**: a stored copy is reused for 20 minutes by automatic syncs; Sync now always fetches. One
  sync fetches under a 2-minute lease; others reuse the copy or read without storing. A failed or
  partial fetch never replaces the stored copy.
- **Semantic runs**: the cache key is a hash of the content, time zone, term (including holidays),
  detected course, contract, instructions, processing and rules versions, provider, model, and the
  owner for private runs. Bump a version in `versions.ts` when its behaviour changes; old results
  are never rewritten.
- **Failures are not cached as results.** A failed or skipped run is tried again after 24 hours,
  never sooner.
- **Rules are not cached**: they are fast, deterministic and depend on each student's course and
  term settings.
- Retention: 5 versions per source plus the current one; failed and skipped runs 30 days.

## Jobs

Public semantic runs are queued during sync and processed by the scheduler tick (`semanticRuns`, two
per tick) under a 10-minute lease, with retries (5 minutes doubling, up to 6 hours, 4 attempts).
When a run succeeds, followers with automatic sync are synced soon after. A sync never waits on a
provider. Private runs execute during the upload, since the student is waiting.

## Change detection and identity

- A changed source is a new version; a reading of it is a new run. `source_obligations` diffs two
  readings by stable key (added, removed, changed), recorded with the run.
- Ingest keeps one task per obligation: items match on source identity first, then on number, title
  and type (`core/matching.ts`). Two qualified series ("Methodology Assignment 2" and "Participation
  Assignment 2") never match.
- When the extractor improves and an item's identity changes ("Quiz" becomes "Quiz 1"), the
  candidate carries its previous ids, so the student's task, edits and reminders move with it instead
  of being removed and re-added.
- A source that now states the time a task had assumed (the same 11:59 PM) confirms it. The deadline
  doesn't move, so nothing is announced, and a date the student set is left alone.
- Items missing from a complete fetch are marked removed at the source. A large share missing at
  once must be confirmed by 3 syncs over 6 hours first; a partial fetch never counts as evidence of
  removal.

## Testing

- Unit: `tests/unit/semantic.test.ts` (availability, validation, chunking, orchestration with the
  mock, merge, cache keys), `recurrence.test.ts`, `matching.test.ts`, `syllabus.test.ts`,
  `public-courses.test.ts`.
- Integration: `shared-sources.test.ts` (shared fetch, privacy, term rollover, queue, reuse,
  retries, identity transitions on the DSC 190 and DSC 180A snapshots), `ai-email-consent.test.ts`,
  `migration-upgrade.test.ts` (0004 on a populated database).
- Benchmark: `npm run bench` on real snapshots with dev and held-out splits ([bench/](../bench/README.md));
  `--semantic` measures a configured provider through the same path as production.

## Limitations

- Semantic extraction is off in production. Gemini 4 Neon has two measured benchmark readings, with
  their failures, in [bench/RESULTS.md](../bench/RESULTS.md). The DSC 190 fixture numbers are simulated.
- Private web sources (shared sheets, links with keys) get rule-based extraction only.
- Rule-based gaps found on held-out cases are listed in [bench/RESULTS.md](../bench/RESULTS.md).
