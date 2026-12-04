# Due Reminder

A deadline manager for university students: a Next.js web app (`src/`) and a native SwiftUI iPhone and iPad app (`ios/`) on the same JSON API. Design rules live in `docs/DESIGN_SYSTEM.md`.

## Interface copy

These rules apply to every screen, component, sheet, dialog, empty state and onboarding step, on iOS and web, for new features and redesigns alike. The full standard is section 8 of `docs/DESIGN_SYSTEM.md`.

- Default to no helper text. Every visible sentence must justify its existence.
- Never explain an obvious interaction.
- Never repeat a title, label, button or placeholder in descriptive text.
- Never expose implementation details (servers, APIs, OAuth, encryption, data sources, docs paths) without a user-facing reason.
- Never add educational, motivational or reassuring filler, or marketing inside the app.
- Prefer intuitive design over instructional paragraphs, and concise labels over complete sentences.
- Use progressive disclosure for optional information.
- Keep necessary accessibility labels, security and privacy disclosures, consent, legal text, destructive-action consequences and error recovery, each as short as it can be.
- Don't add copy to fill space. When copy is removed, remove the container that held it.
- Treat unnecessary interface copy as a product quality defect.
- Change the same copy on both platforms together.
