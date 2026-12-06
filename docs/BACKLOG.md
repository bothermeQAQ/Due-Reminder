# Backlog

Known issues and deferred work that is not scheduled yet. Newest first.

## Known bugs

### React #418 hydration mismatch on the web app

- **Seen:** production (`due-reminder.onrender.com`), demo session, on `/sources` and `/settings`. The browser console logs "Minified React error #418" (server-rendered text differs from the first client render).
- **Since:** before commit 41c3c01. Not caused by the course identity fix.
- **Impact:** none visible so far. React re-renders the affected subtree on the client.
- **Likely cause:** text that depends on the current time or the browser's time zone (relative times such as "Synced 3 min ago", formatted dates) rendered on the server and again on the client.
- **Not reproduced on 1.2 (December 6, 2026):** none in a development build or a production build, with the server in UTC as on Render and the browser in Pacific time, on `/sources`, `/settings` and `/today` in a sample workspace. Page data loads after hydration, and the one time-dependent text in the shell (the sample banner's deletion time) passes its time zone. A browser extension that edits the page before hydration also causes #418.
- **Next step:** if it shows up again, note the browser and its extensions and reproduce with a development build to get the unminified message and the component.

### Weekly rule fills weeks the source excludes (V2 regression, UIUC held-out case)

- **Seen:** `npm run bench`, UIUC CS 498: precision 92% → 71%. "Homework is due every Tuesday" also produces derived items in weeks the page marks "No homework" and before the first homework.
- **Impact:** low-confidence (0.45) items that only reach students through Review, but they are noise there.
- **Next step:** no derived instance in a week the source excludes or before the first explicit item. Measure on dev cases only, since this case is held-out.

## Extraction gaps found by the benchmark

From the held-out cases ([bench/RESULTS.md](../bench/RESULTS.md#known-gaps-from-the-held-out-cases)); each needs a general fix and a dev case before it is tuned.

- The rules never mark work optional ("(Optional)" in a row should set it): 0 of 20 optional or conditional items.
- Project codes without an item word (NC State "P1P1", "P1P2 PP 1") are not recognized.
- Times in a notes column ("Tues. Sept 29 8:15pm-9:35pm") and closing times in a date cell ("(10 am)") are not attached to the item.
- Rows grouped under one date without a date of their own are missed; "PS 1 Quiz Makeup" rows also produce a stray "Problem Set N".
- Labs due "10 minutes before the next lab" (section-specific) get the lab session's date at low confidence instead of no date.

## Deferred

### AI provider integration

Semantic extraction is built and disabled. Choosing a provider and model, writing the adapter, adding configuration and credentials, running live evaluations and turning it on are the owner's decisions. See [AI provider integration](AI_PROVIDER_INTEGRATION.md).

### Semantic reading of private web sources

Shared sheets and links that work as keys get rule-based extraction only: the semantic path reads public sources (shared, once per version) and a student's own uploads and pasted text. Reading a private link would need a private run per student, keyed and retained like an upload's.

### Caching rule-based results

Rule-based extraction runs on every sync. It is fast and depends on each student's course and term settings, so it is not cached; a cache keyed on content, settings and `RULES_VERSION` would only pay off for very large sources.
