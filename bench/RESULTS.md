# Benchmark results

Eight real course sources from six universities: two development cases (UCSD DSC 190 and DSC 180A,
the V2 regression cases), one PDF moved to development (see below), and five held-out cases.
How the benchmark works: [README.md](README.md). Raw results: `results/*.json`.

Every number here is **measured** unless marked **simulated**. The sections up to "Known gaps" are
the rule-based extractor. The first real model reading (Gemini 4 Neon) is in
[Gemini 4 Neon, first reading](#gemini-4-neon-first-reading), the second, AI-first, in
[Gemini 4 Neon, AI-first](#gemini-4-neon-ai-first), the fixes after it in
[Fixes after the AI-first run](#fixes-after-the-ai-first-run), 1.2's routing in
[1.2: Review for exceptions](#12-review-for-exceptions), and the work after it in
[1.2.1: weeks, ranges and exclusions](#121-weeks-ranges-and-exclusions).

- **Baseline**: commit 41c3c01, before V2.
- **V2**: the V2 engine at commit da45dce (rule-based; semantic extraction off, as in production).
- Same snapshots, same ground truth, same scorer for both. Run on 2026-12-04.

## Summary

| | Found | Required found | Precision | Right date | Right time | Wrong date | Invented time | Invented date | Optional/conditional marked | Confident errors |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Held-out · baseline | 82% | 81% | 77% | 70% | 40% | 1 | 0 | 9 | 0/10 | 0 |
| Held-out · **V2** | 82% | 81% | **82%** | 70% | **62%** | 1 | 0 | 9 | 0/10 | 0 |
| Dev · baseline | 66% | 76% | 94% | 66% | 50% | 2 | 3 | 0 | 0/10 | 5 |
| Dev · **V2** | **87%** | **100%** | **97%** | **90%** | **97%** | **0** | **0** | 0 | 0/10 | **0** |
| All · baseline | 75% | 79% | 83% | 68% | 44% | 3 | 3 | 9 | 0/20 | 5 |
| All · **V2** | **84%** | **90%** | **89%** | **80%** | **76%** | **1** | **0** | 9 | 0/20 | **0** |

By source type (V2, all cases): web 85% found / 85% precision / 76% right date; GitHub 63% / 100% /
71%; PDF 100% / 94% / 100%. By difficulty: easy 75% found, medium 87%, hard 82%.

## By case

| Case | Split | Source | Difficulty | Found | Precision | Right date | Right time | Confident errors |
|---|---|---|---|---|---|---|---|---|
| UCSD DSC 190 | dev | GitHub repo | hard | 37% → **63%** | 100% → 100% | 42% → **71%** | 50% → **100%** | 0 → 0 |
| UCSD DSC 180A | dev | web | hard | 58% → **100%** | 92% → **100%** | 58% → **100%** | 50% → **94%** | 0 → 0 |
| UT Austin CS 303E | dev* | PDF | medium | 97% → **100%** | 94% → 94% | 90% → **100%** | – | 5 → **0** |
| UIUC CS 498 Algorithms | held-out | web | medium | 100% → 100% | 92% → **71%** ↓ | 100% → 100% | 0% → **100%** | 0 → 0 |
| UC Berkeley Stat 243 | held-out | web | hard | 88% → 88% | 62% → **74%** | 63% → 63% | 0% → 0% | 0 → 0 |
| NC State CSC 216 | held-out | web | medium | 69% → 69% | 90% → **100%** | 53% → 53% | 41% → 41% | 0 → 0 |
| Stony Brook MAT 125 | held-out | web | medium | 82% → 82% | 88% → **93%** | 81% → 81% | 81% → 81% | 0 → 0 |
| Rochester CSC 290 | held-out | web | easy | 75% → 75% | 100% → 100% | 75% → 75% | – | 0 → 0 |

\* Moved from held-out to dev after the first run; see below.

### DSC 190 with semantic extraction — simulated

`semantic-fixture.json` is a hand-written provider output for this snapshot. Run through validation,
materialization and the merge with the rule-based items, it gives 27/27 found, 100% precision, 24/24
right dates, 16/16 right times, 10/10 optional or conditional items marked, and no confident errors.
One item keeps a date the source leaves open (Redemption Quiz 8 would fall on Thanksgiving): it is
proposed at 0.35 confidence with "Falls on Thanksgiving." and only ever reaches the student through
Review. This shows the code after a provider works; it says nothing about how often a real model
returns that output.

## What V2 changed, measured

- DSC 190: the eight weekly quizzes (one sentence spread over three blocks: count, first date, "start
  of discussion", 10 minutes) are now Quiz 1–8 at 4:00 PM instead of one "Quiz" at an assumed 11:59 PM.
  Every required item is found. The ten optional and conditional items (redemption quizzes, oral exam
  option) are only found by the semantic path, which is off.
- DSC 180A: due times stated once in merged column headers now reach every row, abbreviations (MA,
  PA) are expanded from the document itself, and the duplicate project items are gone.
- UIUC: "due every Tuesday at 9pm unless announced otherwise" now gives each homework its time, and
  the Thursday exception keeps its date without a time.
- Held-out precision rose from 77% to 82%; no held-out metric fell in total.

## First held-out run, and what it changed

The first V2 run on the held-out set measured: 86% found, 84% precision, 76% right date, 62% right
time, 3 wrong dates, 3 invented times, 5 confident errors (all five in the UT Austin PDF). Those
errors exposed general bugs, present since before V2, which were then fixed:

1. A week number in front of a date ("12 Monday, 11/9", where 12 is the week) was read as the time
   12:00. A time now has to be stated (11:59, 5pm, noon, at 5).
2. "Review 12/4" lost its date: the item-number mask hid the 1 of 12/4.
3. A line such as "Wednesday, 10/14 HW7" was taken for a bare date heading, so HW7 was dropped and
   its date leaked to later items (Projects 2 and 3).
4. A merged "Wk Date" column read the date 11/23 as week 11.
5. "Turn in worksheets, homeworks and projects on Canvas" became two week-only items (V2 regression).
6. One numbered item listed on two days in a document ("Exam 2" in a run-on schedule line and in
   the deliverables table) produced two confident items; both now go to Review naming the other day.

UT Austin then moved to dev, as the protocol requires. These fixes changed no held-out metric. One
changed held-out items: in Berkeley, where each makeup-quiz row also produces a stray "Problem Set N"
on another day, fix 6 now flags both copies (confidence 0.6 → 0.5, "Also listed for …"). Each fix has
a unit test that fails without it.

The scorer changed once after the first run: an item numbered on one side only ("Midterm" vs
"Midterm 1") now matches within 3 days instead of on the same day only, so an item found on the
wrong day counts as a wrong date rather than as a miss plus a false positive. It applies to every
run above (it moved Stony Brook's midterm, found one day early, from a miss to a wrong date).

## Known gaps, from the held-out cases

- UIUC precision fell (92% → 71%): the weekly rule fills weeks the page marks "No homework" and the
  week before the first homework with derived items. They are low confidence (0.45) and only reach
  the student through Review, but they are noise. Next: no derived instance in a week the source
  excludes or before the first explicit item. **V2 regression.**
- Optional work is never marked optional by the rules (0/20): "(Optional)" in a row should set it.
- Project codes without an item word (NC State "P1P1", "P1P2 PP 1") are not recognized: 8 misses.
- Times in a notes column (Stony Brook exams "Tues. Sept 29 8:15pm-9:35pm") and closing times in a
  date cell (Berkeley makeups "(10 am)") are not attached.
- Rows grouped under one date without a date of their own (Berkeley activities and Assignment 2)
  are missed; "PS 1 Quiz Makeup" rows also produce a stray "Problem Set N" item.
- Labs due "10 minutes before the next lab" (section-specific) get the lab session's date at low
  confidence instead of no date (NC State: 9 invented dates, none confident).

## Gemini 4 Neon, first reading

**Measured** on 2026-12-04: Google Gemini API, model `gemini-4-neon`, through the production path
(chunking, orchestration, validation, materialization, merge), on the rules at commit 4012560 plus
the uncommitted Gemini adapter. Raw results: `results/gemini-4-neon.json`. Not enabled in production.

**Integrity.**
- Every reading is the model's first. The instructions, contract and validation were not changed
  for it. The only change after a response was the adapter's schema (Gemini rejected the full
  schema with HTTP 400 before reading anything; no tokens were billed).
- Dev: DSC 190, DSC 180A, UT Austin. Untouched held-out: NC State, Stony Brook, Rochester.
- UIUC and Berkeley are labeled held-out, but both were inspected and used to tune unfinished
  rule changes (branch `wip/parser-recurrence-exceptions`, not part of this run). They are reported
  apart and are not clean held-out data.
- Two readings failed: Berkeley and UT Austin used the full 16,000 output tokens (12,000 and 13,100
  of them thinking) and the JSON was cut off. As in production, a failed reading adds nothing.

**Gemini alone** (its reading scored on its own; 6 of 8 cases):

| | Found | Precision | F1 | Right date | Right time | Invented time | Invented date | Optional/conditional marked |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Untouched held-out (3) | 47/47 | 100% | 100% | 37/37 | 31/33 | 0 | 0 | – |
| UIUC (inspected) | 12/12 | 100% | 100% | 12/12 | 11/11 | 1 | 0 | 1/1 |
| Dev (DSC 190, DSC 180A) | 38/46 | 70% | 76% | 35/43 | 19/34 | 7 | 1 | 10/10 |
| **All six** | 97/105 | 86% | 89% | 84/92 | 61/78 | 8 | 1 | 11/11 |

Rules alone on the same six cases: 83/105 found, 93% precision (F1 86%), 73/92 right date, 64/78
right time, 0/11 optional or conditional work marked. Open dates (labs due before each student's own
section, an undated quiz) were left open by Gemini 12 of 13 times, by the rules 0 of 13.

**Rules + Gemini, as a sync merges them** (all eight; the two failed readings leave the rules alone):
155/167 found (rules alone 141/167), 78% precision (rules alone 89%), right date 135/154 (123/154),
right time 75/84 (64/84), optional or conditional marked 2/20 (0/20), confident errors 4 (0).

**What went wrong, by inspection:**
- *Merge duplicates.* The merge matches titles only, so the same deadline named two ways is kept
  twice: DSC 180A "MA 1" and "Methodology Assignment 1", "PA for Week 2" and the rules' weekly item,
  "Q2 Project Proposal" and "Proposal" (19 extra items); NC State "Guided Project 1" and "Project 1",
  "Syllabus Quiz" and "Quiz". The 4 merged confident errors are the rules' copies of NC State
  items that Gemini also produced: duplicates, not wrong dates.
- *Merge drops correct work.* "Weekly Quiz Redemption 1" counts as the same item as "Quiz 1" on
  another day, so the 8 redemption quizzes Gemini found are dropped and the 8 correct quizzes get a
  false "the source also gives another date" warning (confidence 0.45, so Review).
- *Duplicates inside the reading.* DSC 190: Gemini reported the weekly assignment series and each
  assignment by name; validation didn't merge "Assignment 1" with "Assignment 01: The Haunted Server"
  (8 duplicates).
- *Times validation removed.* DSC 180A: Methodology Assignments 1–7 came with 23:59 but quoted only
  the dates, so validation dropped the time. NC State: Exams 1–2 at 15:00 were correct, but
  validation reads "3:00:00PM" as 03:00 (`clocksIn` ignores AM/PM after seconds) and dropped them.
- *Invented times and dates.* DSC 190 redemption quizzes at 16:00 (the source says "held during
  discussion section", which starts at 4:00; the label has no time); Redemption Quiz 8 dated Nov 27,
  Thanksgiving, flagged with a holiday warning (the label leaves it open). UIUC Homework 4 given the
  "every Tuesday at 9pm" time on a Thursday.
- *Titles.* Gemini keeps the source's abbreviations ("MA 1", "PA for Week 2"); 8 DSC 180A items
  were correct in date and time but unmatched by title, so the strict score shows them as 8 misses
  plus 8 false positives.

**Usage**, as Gemini reported it. Cost at $3 / $15 per million input / output tokens, thinking
included in output; not checked against the Google billing console.

| Case | Chunks | Input | Output | of which thinking | Cost | Seconds |
|---|---:|---:|---:|---:|---:|---:|
| UCSD DSC 190 | 5 | 63,946 | 21,418 | 17,434 | $0.513 | 180.5 |
| UCSD DSC 180A | 1 | 7,916 | 9,059 | 5,927 | $0.160 | 96.9 |
| UT Austin CS 303E (failed, cut off) | 1 | 7,703 | 16,000 | 13,100 | $0.263 | 117.7 |
| UIUC CS 498 | 1 | 6,489 | 12,044 | 9,775 | $0.200 | 97.4 |
| UC Berkeley Stat 243 (failed, cut off) | 1 | 7,638 | 16,000 | 11,998 | $0.263 | 135.9 |
| NC State CSC 216 | 1 | 8,981 | 14,672 | 7,527 | $0.247 | 105.9 |
| Stony Brook MAT 125 | 1 | 7,434 | 12,808 | 9,905 | $0.214 | 87.2 |
| Rochester CSC 290 | 1 | 7,311 | 3,148 | 2,511 | $0.069 | 26.2 |
| **Total** | 12 | 117,418 | 105,149 | 78,177 | **$1.93** | 847.7 |

Thinking was 74% of output tokens and about 61% of the cost.

## Gemini 4 Neon, AI-first

**Measured** on 2026-12-04 on four courses, one new reading each: DSC 190, DSC 180A, Berkeley and
UT Austin. Raw results: `results/gemini-4-neon-ai-first.json` (UT Austin ran separately after the
first part reached its $0.60 cap) and `results/gemini-4-neon-replay.json` (the first readings run
again through the new code, with no request). Not enabled in production.

**What changed** (instructions and processing version 1.1.0):
- Request: thinking level `low` (the model's default is `high`), 16,000 output tokens and 180
  seconds per request. An answer cut off at the limit fails the run and is not asked again.
- Websites, repositories, syllabi and emails: a successful reading decides what the sync applies.
  The rules give identity and are the fallback. Items only the rules found are kept, but neither
  created nor removed because of the reading.
- Identity: subtitles, leading zeros, initials ("MA 1") and contained words ("Guided Project 1") on
  the same day. Different numbers never pair, and pairs are one to one. The same logic removes a
  reading's own duplicates.
- Validation reads "3:00:00PM" as 15:00. The instructions ask for each obligation once, exceptions
  and changes inside the recurring rule (code applies them), and a quote for every passage a date or
  time comes from.

**Integrity.**
- The identity rules come from the defects listed under the first reading.
- The initials check was corrected after a replay of the DSC 180A reading showed that title
  normalisation expands "PA". That is a bug in the new code, found on a dev case.
- One reading per course; nothing was changed after seeing it.
- Berkeley was inspected earlier and is not clean held-out data.

**Four courses** (a failed reading leaves the rules alone, as in production):

| | Readings | Found | Precision | F1 | Right date | Right time | Invented time | Invented date | Optional/conditional marked |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Rules only | – | 94/108 | 89% | 88% | 86/105 | 33/40 | 0 | 0 | 0/19 |
| First reading + old merge | 2 of 4 | 96/108 | 76% | 82% | 86/105 | 33/40 | 0 | 0 | 2/19 |
| New reading alone | 4 of 4 | 100/108 | 88% | 90% | 89/105 | 18/40 | 7 | 1 | 19/19 |
| **New reading, AI-first with rules** | 4 of 4 | **108/108** | **95%** | **97%** | **97/105** | 33/40 | 7 | 1 | **19/19** |

On the two courses read both times (DSC 190, DSC 180A), with the new code:

| | Found | Precision | Right date | Right time |
|---|---:|---:|---:|---:|
| First reading (replayed, no request) | 46/46 | 100% | 43/43 | 34/34 |
| New reading | 46/46 | 92% | 42/43 | 33/34 |

The new code removed every duplicate: DSC 180A had 19 extra items under the old merge, DSC 190 had 8
inside the reading, and 0 remain. The 8 DSC 190 redemption quizzes are kept, with no false conflict.
The new reading was a little worse than the first on these two courses (below).

**Errors left, by inspection.**

*Model errors:*
- DSC 190: the first chunk sees only Assignments 01–02, so it reported the other six as a weekly
  rule, "Weekly Assignments (03–08)". Validation removed its count of 6, which the source doesn't
  give. The rule then ran to the end of term, adding Assignments 9–12 (4 false positives, sent to
  Review). The new "list items once" instruction made this possible across chunks.
- DSC 180A: "Submit your Q1 project as well as the Q2 project proposal" was reported as one item.
  It pairs with the rules' "Proposal", so the rules' separate "Project" is kept, not created: a new
  follower would miss it.
- DSC 190: redemption quizzes at 16:00 (from "during discussion"; the label has no time), and
  Redemption Quiz 8 dated on Thanksgiving (flagged). Unchanged from the first reading.
- Berkeley: two optional library workshops reported (not in the label).
- DSC 180A: Methodology Assignments 1–7 came back at 23:59, the right time. Gemini quoted only the
  dates ("MA 1 (due Oct. 5th)"), not the sentence with the time ("Assignments are due … Mondays at
  11:59PM"), despite the new instruction. Validation removed the times as unsupported, and AI-first
  keeps the rules' 23:59.
- DSC 180A: abbreviated titles ("MA 1", "PA for Week 2") still count as misses when the reading is
  scored alone. Their dates are right, and they pair under AI-first.

*Application errors:*
- Berkeley: 7 quiz makeup windows ("Mon Sep 14 - Wed Sep 16 (10 am)") became undated. Validation
  checks only the first day of a written range, so the closing day looks unsupported. The rules had
  these dates, but under AI-first their items are kept, not applied. Not fixed here.

**Usage**, as Gemini reported it, at $3 / $15 per million input / output tokens, thinking included:

| Case | First: output (thinking) | First: cost, seconds | New: output (thinking) | New: cost, seconds |
|---|---:|---:|---:|---:|
| UCSD DSC 190 (5 chunks) | 21,418 (17,434) | $0.513, 180.5 | 9,795 (4,480) | $0.341, 86.0 |
| UCSD DSC 180A | 9,059 (5,927) | $0.160, 96.9 | 5,733 (2,014) | $0.110, 39.2 |
| UC Berkeley Stat 243 | 16,000 (11,998), cut off | $0.263, 135.9 | 8,739 (2,706) | $0.155, 59.1 |
| UT Austin CS 303E | 16,000 (13,100), cut off | $0.263, 117.7 | 10,033 (1,927) | $0.174, 61.0 |
| **Total** | 62,477 (48,459) | **$1.20**, 531.0 | 34,300 (11,127) | **$0.78**, 245.3 |

Input was about the same (87,203 and 88,587 tokens). Thinking went from 78% of output to 32%, and no
reading was cut off. The four new readings cost $0.78, plus a $0.0008 probe of the thinking setting.

## Fixes after the AI-first run

**Measured** on 2026-12-04: one new reading each of Berkeley, DSC 190 and DSC 180A, scored through
the final code. Raw results: `results/gemini-4-neon-fixes-part1.json` to `-part3.json` (the live runs)
and `results/gemini-4-neon-fixes.json` (the same readings, recorded with Gemini's own answer, run
through the final code with no request). Instructions and processing version 1.2.0. Not enabled in
production.

**What changed.**
- Validation reads either end of a written date range.
- A series count or end the source doesn't give leaves the series unresolved, instead of running it
  to the end of term.
- A relative item's time is checked like any other. A relative date that would fall on a holiday is
  left open.
- Quotes from a table's header are found: the model is shown headers, but validation didn't check
  them.
- A time stated once in a course-wide rule supports the items on the days that rule names.
- A reading item that names several deliverables the rules found apart stays several items, and the
  instructions ask for one item per deliverable.
- Required, optional and conditional work under one name are never merged.

**Integrity.**
- Each defect has a unit test that fails on the previous code.
- The table-header bug turned up while inspecting the new DSC 180A reading (a dev case). Its fix is
  general.
- One attempt per request. DSC 190 ran with 7,000 output tokens per request instead of 16,000, so
  the worst case stayed within the $1 budget; no request reached that limit.

**The same three courses, AI-first with rules:**

| | Found | Precision | Right date | Right time | Invented time | Invented date | Optional/conditional marked |
|---|---:|---:|---:|---:|---:|---:|---:|
| AI-first run (`6b7615c`) | 78/78 | 93% | 67/75 | 33/40 | 7 | 1 | 19/19 |
| **New readings, final code** | **78/78** | **96%** | **75/75** | **40/40** | **0** | **0** | 19/19 |

- Berkeley: the seven makeup windows now keep their dates and 10 AM times, still optional (32/32
  dates, 6/6 times; before, 25/32 and 0/6).
- DSC 190: no Assignments 9–12. Redemption quizzes have no invented time, and Quiz 8's, which would
  fall on Thanksgiving, is left open.
- DSC 180A: Q1 Project and Q2 Project Proposal are separate items, both at 11:59 PM. Gemini alone now
  keeps 10 of 18 times (2 before), because its quotes from the table header are accepted.
- The first readings of all six courses, run through the final code, stay at 105/105 found and 100%
  precision; invented times fall from 8 to 1, invented dates from 1 to 0.

**Left:**
- DSC 190: Gemini still reports Assignments 3–8 as a rule with a count the source doesn't give. It
  is now one undated item in Review: the one false positive here.
- Berkeley: two optional library workshops reported (not in the label).
- UIUC Homework 4 (first reading): Gemini quoted the Tuesday 9 PM homework rule as the Thursday
  item's own evidence, and a time in any of an item's quotes is accepted. Not one of the defects
  addressed here.
- DSC 180A: abbreviated titles ("MA 1") still count as misses when the reading is scored alone.

**Usage:**

| Case | Input | Output (thinking) | Cost | Seconds |
|---|---:|---:|---:|---:|
| UC Berkeley Stat 243 | 7,864 | 13,531 (2,365) | $0.227 | 74.9 |
| UCSD DSC 190 (5 chunks) | 64,956 | 10,678 (5,337) | $0.355 | 89.9 |
| UCSD DSC 180A | 8,118 | 4,436 (2,154) | $0.091 | 31.2 |
| **Total** | 80,938 | 28,645 (9,856) | **$0.673** | 196.0 |

## 1.2: Review for exceptions

**Measured** on 2026-12-06 at commit a1b2dca. Raw results: `results/rules-1.2.json` (rule-based, as in
production without AI) and `results/replay-1.2.json` (the recorded readings from
[Fixes after the AI-first run](#fixes-after-the-ai-first-run), run again through 1.2's code with no
request; three cases, so the held-out AI row is Berkeley alone).

"Added without Review" is the share of produced items that 1.2 adds at once at the default 80%
setting (`trusted` in `scripts/bench.ts`, which mirrors `routeCandidates`). A "confident error" is
such an item with a wrong or invented date or time, unmarked optional work, or no real deadline
behind it. In 1.1 every upload went to Review, and AI items were capped below the setting, so none
of them was added without Review (from the code, not measured).

| | Found | Precision | Right date | Right time | Optional/conditional marked | Confident errors | Added without Review |
|---|---:|---:|---:|---:|---:|---:|---:|
| Rules · dev | 87% | 97% | 90% | 97% | 0/10 | 0 | 39% |
| Rules · held-out | 82% | 82% | 70% | 62% | 1/10 | 0 | 20% |
| **AI with rules · dev** | 100% | 98% | 100% | 100% | 10/10 | **0** | **76%** |
| **AI with rules · held-out (Berkeley)** | 100% | 94% | 100% | 100% | 9/9 | **0** | **71%** |

- The rules mark "optional", "extra credit" and "bonus" work optional; one held-out item is now
  marked (0 before). Rule-based extraction is otherwise unchanged from V2.
- Rule-based syllabus rows mostly stay in Review. In the UT Austin PDF, 26 of the 33 items are at
  70% and 6 lower, below the setting, and 2 of the 33 aren't deadlines; 1 item is added at once.
- Scored alone, without rules, the DSC 180A reading shows 8 confident errors. All 8 are "PA for
  Week 2" to "PA for Week 9" with the right dates and times; the scorer doesn't match them to
  "Participation Assignment" (the abbreviation gap above). Production always reads with rules,
  where DSC 180A has none.

## 1.2.1: weeks, ranges and exclusions

**Measured** on 2026-12-06 on `main` after a38e84b. Raw results: `results/rules-1.2.1.json` and
`results/replay-1.2.1.json` (the same three recorded readings as 1.2, run again with no request).

**Split changes.** Two cases moved from held-out to dev, because this round's fixes came from their
documented results: UIUC CS 498 (a weekly rule that filled weeks the page excludes) and UC Berkeley
Stat 243 (optional library sessions added as tasks). The runs before each move are kept:
`results/rules-1.2.1-first.json`, `results/replay-1.2.1-first.json` and
`results/replay-1.2.1-sessions-first.json`. Nothing was tuned on the other held-out cases. With both
moves, no recorded AI reading is held-out any more.

Added without Review, with the splits 1.2 used (both cases still held-out):

| | 1.2 | 1.2.1 |
|---|---:|---:|
| Rules · dev | 39% | **91%** (63/69) |
| Rules · held-out | 20% | **35%** (33/93) |
| **AI with rules · dev** | 76% | **92%** (45/49) |
| **AI with rules · held-out (Berkeley)** | 71% | **97%** (38/39) |

Final, with the new splits:

| | Precision | Optional/conditional marked | Confident errors | Added without Review |
|---|---:|---:|---:|---:|
| Rules · dev | 97% | 1/20 | 0 | 67% (84/125) |
| Rules · held-out | 97% | – | 1 | 64% (23/36) |
| **AI with rules · all (dev)** | **99%** | **19/19** | **0** | **94%** (83/88) |

AI with rules finds every item (100%) with the right date and time in all three cases. The rate rose
because of what is now added, not a lower setting (still 80%):

- A week or range the source gives ("Week 5", "finals week") is added as that week, with no day made
  up; before, it waited in Review.
- Optional work is added and marked optional. Conditional work (a makeup, an option, an opt-in) still
  waits in Review.
- A listed item that a stated rule confirms is no longer marked down (the UIUC case).
- A series skips the weeks the source excludes, and a line that calls an item off cancels it, in the
  rules and in AI readings (see [DEADLINE_ENGINE.md](../docs/DEADLINE_ENGINE.md)).
- An optional session to attend (an item of no work type that is only a time slot on one day, with
  nothing to hand in and no credit in its quotes) is not taken for a deadline. It removed the two
  confident AI errors, Berkeley's optional library LaTeX sessions; optional work and extra credit are
  kept.

What still waits in Review, by reason:

- **AI with rules (5 of 88):** conditional work (3: a makeup quiz, an oral exam option, an email
  opt-in); a date the source leaves open (2: a redemption quiz on Thanksgiving, and "Weekly Assignments
  3–8", which is not a deadline).
- **Rules alone:** rows listed on two dates and windows (Berkeley), lab windows (NC State), row dates
  and exams listed on two days (UT Austin), one homework (UIUC).

The one confident rules error is a Stony Brook midterm with the wrong row date. That case is
held-out, so it is listed in [BACKLOG.md](../docs/BACKLOG.md) for a general fix with a dev case first.
