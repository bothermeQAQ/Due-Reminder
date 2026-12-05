# Canvas through institutional OAuth (V1.2)

**Status: implemented, off.** "Sign in with Canvas" appears only for a school listed in `CANVAS_OAUTH_CONFIG`, and the list is empty in production. The Calendar Feed (ICS) stays the way to connect Canvas until a school issues a developer key. Personal access tokens are retired (`410 token_retired`); the app never asks for a university password and never scrapes Canvas pages.

## What the connection reads

Exactly these read-only endpoints, requested as Canvas scopes (`CANVAS_OAUTH_SCOPES` in `src/server/adapters/canvas-api.ts`):

| Scope | Used for |
|---|---|
| `url:GET\|/api/v1/users/:id` | `users/self`: the Canvas user ID, to tell connections apart |
| `url:GET\|/api/v1/courses` | the student's active courses, with the term (`include[]=term`) |
| `url:GET\|/api/v1/courses/:course_id/assignments` | assignment names, descriptions, due, unlock and lock dates, links |
| `url:GET\|/api/v1/courses/:course_id/quizzes` | quiz titles and dates |
| `url:GET\|/api/v1/calendar_events` | course calendar events (exams, sections) |
| `url:GET\|/api/v1/planner/items` | yes/no flags: submitted, late, missing, excused, graded |

Not requested: submissions, scores or grades (the planner's `graded` is a yes/no flag; no score is read), conversations, discussion bodies, announcements, syllabus bodies, files, rosters, enrollments of others, and any write access.

## How it is handled

- Tokens are stored encrypted (AES-256-GCM) in the database, refreshed when they expire, and revoked at Canvas (`DELETE /login/oauth2/token`) on disconnect, on reconnect (the replaced grant) and on account deletion.
- Each connection belongs to one student. Nothing from it enters the shared public-course cache, and Canvas data is never sent to an AI provider.
- Reconnecting the same Canvas updates the existing connection; a student's edits, completions and Review decisions survive re-syncs.
- The OAuth `state` is single use, expires in 10 minutes and is bound to the student who started it.

## Settings a Canvas administrator would use

Developer Keys → **+ API Key**:
- Redirect URI: `https://due-reminder.onrender.com/api/integrations/canvas/oauth/callback`
- **Enforce Scopes** on, with exactly the six scopes above; **Allow Include Parameters** on (for the term).
- Key name *Due Reminder*; the owner's contact as the key owner email.

The issued client ID and secret go into Render as `CANVAS_OAUTH_CONFIG='[{"baseUrl":"https://canvas.ucsd.edu","name":"UC San Diego","clientId":"…","clientSecret":"…"}]'`; never into Git or the app.

## UC San Diego: how approval appears to work

Read from UCSD's public pages on 2026-12-05; confirm with the offices before relying on it.

- **Canvas integrations are vetted by Educational Technology Services** because they may exchange FERPA-protected information. Canvas questions go to `canvas@ucsd.edu`. Tool requests for courses come through an academic department representative, about 60 days before a course goes live ([EdTech: Instructional Tools](https://edtech.ucsd.edu/instructional-tools/index.html), [CINFO](https://cinfo.ucsd.edu/)). UCSD's pages describe installing LTI tools; they do not describe issuing API developer keys to student-built apps, so the first step is to ask.
- **Third-party data security review (OIA)** applies to software that touches UCSD data or system access. It typically asks for a HECVAT (Full or Lite) or SOC 2 Type 2 report or equivalent, an incident response plan, a customer notification plan, evidence of cyber insurance, and may require the UC Appendix DS data security addendum. Contact: `oia-rc@ucsd.edu` ([IT Software Purchase Guide](https://blink.ucsd.edu/buy-pay/goods/comp-tech/software/it-software-purchase-guide.html)).
- **Privacy review** by the Campus Privacy Office may also apply to personal data ([Campus Privacy Office](https://privacy.ucsd.edu/services/index.html)).

What the owner would need before an OIA review: a completed HECVAT Lite, a written incident response and notification plan, and an answer on cyber insurance. Due Reminder has none of these today, and it has no SOC 2 or ISO certification.

## Proposal (draft for the owner to send; nothing has been sent)

> **To:** canvas@ucsd.edu
> **Subject:** Request: read-only Canvas API developer key for a student deadline app
>
> Hello,
>
> I'm [your role, e.g. an undergraduate in …] and built Due Reminder, a deadline app for students (web and iPhone; version 1.0 was approved for the App Store). Students can already add their Canvas Calendar Feed. I'd like to ask whether ETS would consider issuing a Canvas API developer key so students can connect with "Sign in with Canvas" instead, which also shows whether each assignment has been submitted; the feed doesn't include that.
>
> What the key would allow, with Enforce Scopes on:
> - Read only: the student's own profile ID, active courses with term, assignments, quizzes, calendar events, and planner items.
> - No submissions, scores or grades, conversations, files, rosters, or write access.
> - Redirect URI: https://due-reminder.onrender.com/api/integrations/canvas/oauth/callback
>
> How the data is handled:
> - Each student authorizes their own account, and tokens are stored encrypted.
> - Tokens are revoked when a student disconnects or deletes their account.
> - Data is used only to show that student's deadlines. It is not shared, sold, used for ads or analytics, or sent to AI services.
>
> I understand this may need an OIA security review and a privacy review. I'm happy to complete a HECVAT Lite, start with a small pilot, or follow whatever process you recommend. If issuing a key isn't possible, the Calendar Feed will remain the way students connect.
>
> Thank you,
> [name, department, UCSD email]

Do not claim FERPA compliance or certification, institutional endorsement, or security guarantees in any message; none has been established.
