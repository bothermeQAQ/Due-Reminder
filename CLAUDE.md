# Due Reminder

A deadline manager for university students: a Next.js web app (`src/`) and a native SwiftUI iPhone and iPad app (`ios/`) on the same JSON API. Design rules live in `docs/DESIGN_SYSTEM.md`.

This branch, `dev/2.0`, is the next release after 1.2: the fixes first prepared as 1.3, plus accounts, sign-in and Canvas OAuth. `main` stays at the submitted 1.2 for fixes, which are merged into `dev/2.0`; nothing goes from here to `main` until 2.0 ships. Versions and branches: `docs/RELEASES.md`.

## Interface copy

These rules apply to every screen, component, sheet, dialog, empty state and onboarding step, on iOS and web, for new features and redesigns alike. The full standard is section 8 of `docs/DESIGN_SYSTEM.md`.

- Default to no helper text. Every visible sentence must justify its existence.
- Never explain an obvious interaction.
- Never repeat a title, label, button or placeholder in descriptive text.
- Never expose implementation details (servers, APIs, OAuth, encryption, data sources, docs paths) without a user-facing reason.
- Say "AI", never the AI provider or model. Describe third-party processing and consent in the privacy policy without naming the provider (`tests/unit/product-copy.test.ts`).
- Never add educational, motivational or reassuring filler, or marketing inside the app.
- Prefer intuitive design over instructional paragraphs, and concise labels over complete sentences.
- Use progressive disclosure for optional information.
- Keep necessary accessibility labels, security and privacy disclosures, consent, legal text, destructive-action consequences and error recovery, each as short as it can be.
- Don't add copy to fill space. When copy is removed, remove the container that held it.
- Treat unnecessary interface copy as a product quality defect.
- The only exception is the skippable first-run tour. It never justifies teaching copy on an everyday screen.
- Change the same copy on both platforms together.

## Deadline engine

These hold for every change to extraction, sync and ingest. How the engine works: `docs/DEADLINE_ENGINE.md`.

- Code does the date math. A model may only describe what a source says, quoting it; deterministic code validates that and computes every date, recurrence, time zone and holiday.
- Never invent precision: no assumed 11:59 PM, no window collapsed to a day, no date for an item the source leaves open. What can't be resolved goes to Review.
- Unvalidated model output never becomes trusted state, and a model never writes to the database. A validated reading's items are routed like any source's; optional and conditional work, and anything validation or code couldn't establish, goes to Review. Review is for exceptions.
- No provider, model or vendor SDK in the core, and none chosen by default. Semantic extraction stays off until the owner configures and validates a provider. The test mock never runs in production, and mock or fixture results are never reported as model accuracy.
- Fix the general case: no course codes, titles or URLs in the extractor. DSC 190 and DSC 180A are regression cases.
- Share only public sources. Never merge different terms or uncertain course offerings, and never subscribe a student to anything.
- A student's edits, completions, reminders and Review decisions survive re-syncs, extractor changes and migrations. Migrations are additive and tested on a populated database.
- When the contract, instructions, processing or rules change behaviour, bump their version in `src/server/intelligence/versions.ts`.
- Check extraction changes with `npm run bench`, and never tune on held-out cases. Label results measured, simulated or pending.
