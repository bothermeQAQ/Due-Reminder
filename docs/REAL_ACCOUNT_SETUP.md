# Connect a student's sources

Create a regular Due Reminder account with its own password. Select the course term and America/Los_Angeles in setup. The public demo is a separate sandbox.

| Source | Student workflow | Evidence to check |
|---|---|---|
| Canvas | Sign in to UCSD Canvas, complete Duo, then open Calendar → Calendar Feed. Paste the private link directly into Sources → Canvas Calendar Feed. Run Sync now. | Compare an upcoming assignment and a past assignment against the course page. Check the calendar filter, course, date, time, link and timezone. A date-only Canvas assignment is interpreted as 11:59 PM in the course timezone. Confirm that inference in Canvas. |
| Course site | Sources → Course websites and GitHub → select DSC 180A or DSC 190 (Fall 2026), or paste a specific schedule page. Choose Add. | Review the first batch. Inspect the quoted evidence, accept specific rows, then use Sync now after a published change. HTML import reads the supplied page. Add separate mentor or section schedules individually. GitHub scans a bounded set of public Markdown files. |
| Syllabus | Open Syllabus, Modules or Files in the course's Canvas page and download the instructor's PDF. Use Review → Upload files. | Select the course and term, inspect individual dates, late windows and OCR warnings, and deselect duplicate summaries. |
| Gradescope | Open your course, save its assignment page as HTML, then upload it in Review. You can also paste the assignments table. | Compare regular deadline, late deadline and submitted status. Repeat the import for later changes. |
| Email | Upload a selected course notification as an .eml, or paste its text in Review. | Check the sender, quoted history, reference date and whether a change updates the original task. |
| Gmail OAuth | Configure a Google Cloud **Web application** client, enable Gmail API, configure consent and testing users, and set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET. Register the exact APP_URL plus /api/integrations/gmail/callback as an authorized redirect URI. Connect in Sources and complete Google's consent screen. | The app requests gmail.readonly, then applies course/platform filters. The permission itself allows mailbox reads. Confirm the filter and processed messages before depending on the results. |

Keep feed links and authorization material out of messages, screenshots and shared files. The calendar feed can omit unpublished or out-of-window work and does not supply submission state. Marking a task done in Due Reminder is local. Gradescope-only items and instructor announcements need their own source.
