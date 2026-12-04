# Benchmark results

Eight real course sources from six universities: two development cases (UCSD DSC 190 and DSC 180A,
the V2 regression cases), one PDF moved to development (see below), and five held-out cases.
How the benchmark works: [README.md](README.md). Raw results: `results/*.json`.

Every number here is **measured** on the rule-based extractor unless marked **simulated**. No AI
provider is configured, so the accuracy of a real model is **pending**: there are no model numbers.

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
