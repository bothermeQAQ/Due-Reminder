# Class chats

A text-only chat for the students of one course offering. Free, optional, and kept below deadlines in the app: Class chats is a row in the web sidebar and in More on iPhone and iPad, and a course page shows a chat button only when a chat exists for it.

## Scope

- **One chat per offering.** The key combines school, term, course code and optional section. A blank section means the whole course. Each chat has its own approval, history and moderators.
- Never merged across schools or terms. DSC 190 Fall 2026 and DSC 190 Winter 2027 are different chats.
- Text only. No direct messages, files, images, voice, payments or reactions.
- Messages never touch deadlines, tasks, reminders or Review, and never go to an AI service.
- Demo accounts don't see class chats.

## Who can do what

| Role | How | Can |
|---|---|---|
| Member | Approved request | Read, post, reply, report, block, mute, leave, search |
| Course moderator | An administrator promotes an approved, eligible member from the chat’s member menu | Everything a member can, plus review requests and reports, hold decisions, pause, remove and ban members of *their* chats, the pinned notice |
| Administrator | `CHAT_ADMIN_EMAILS`, or `npm run chat:admin -- grant <email>` | Manage schools, chats, moderators, platform bans and review queues across schools. Reading the full conversation requires personal membership. |

Roles are checked on the server for every request (`server/community/access.ts`). Staff pages and APIs answer 404 to everyone else, so nothing reveals that they exist. A role needs a verified, non-demo account and stops working when its email stops being verified or the account is banned. Nothing the browser or app sends can grant a role.

### The first administrator

1. Sign up with the address that will administer chats and verify it.
2. Either set `CHAT_ADMIN_EMAILS=that@address` on the server and restart, or on a machine with `DATABASE_URL` for that database run:

   ```bash
   npm run chat:admin -- grant that@address
   npm run chat:admin -- list
   ```

3. Sign in on the web. **Moderation** appears in the sidebar. Revoke with `npm run chat:admin -- revoke that@address` (and remove it from `CHAT_ADMIN_EMAILS` if listed). Grants and revocations are in the activity log.

## Setting up a school and its chats

Moderation → **Schools** → Add school: name, the exact student email domains (only verified addresses at these domains can ask to join), optional Canvas host.

Moderation → **Chats** → New chat: school, course code, optional section, title, term season and year, first and last day of term. Add the private verification method that students should use while they wait. The database keeps the normalized code (`dsc190` → `DSC 190`) unique within a school, term and section. Set the section at creation. Changing a label later leaves the approval scope intact. A chat is read-only 7 days after the last day of term.

Only open a chat if someone can check enrollment. Arrange a second reviewer for conflicts. Administrators can review without joining the chat. Promote trusted, approved classmates if needed. Moderators can see school emails and reports, so assign this role sparingly.

## Joining: manual review

Every request waits for a person. On its own, nothing grants access: a .edu address, a Google or Apple account, a calendar feed, a PDF, a link or anything the student types.

1. The student signs in with a verified school email at the chat's school.
2. **Request to join:** display name (2–32 characters), section (fixed for a section chat, otherwise optional), and acceptance of the current rules (`CHAT_RULES_VERSION`).
3. They get a reference such as `DR-7KQ2-M4XN` and the chat's verification note.
4. Match the reference privately to the same verified address and the specific course, term and section using a permitted channel, such as a private message from an enrolled course account to the reviewer. A display name, reference or public course document alone cannot establish enrollment. Never publish codes or request roster exports. Decline if the match cannot be confirmed.
5. Moderation → **Requests** shows the reference, display name, section, school email, school, course, term and time. **Approve**, or **Decline** with a reason the student sees (and an optional note).
6. The student gets an in-app notification (and a push if they turned push on). Never email.

Never ask for a school password, two-factor codes, a student ID number, an SSN, a transcript, grades, a private Canvas calendar link, a Canvas token or screenshots. There is no upload anywhere in class chats.

A reviewer cannot decide their own request, release their own held messages or resolve a group of reports involving them. A declined student can ask again after 24 hours. After 3 declines only **Contact moderators** remains. A student can cancel a waiting request. Approval lasts the term; `CHAT_VERIFICATION_DAYS` asks for confirmation more often, and **Ask members to confirm** (chat page) does it on demand. This also pauses moderators and invalidates the return privileges of former members. An independent administrator can still review requests.

### Later changes

| Event | Result |
|---|---|
| Leaves | Can rejoin as an ordinary member only while the same manual approval and email remain valid. A new review is required after expiry or a room-wide recheck |
| Removed | Loses access at once; may ask again 24 hours after the removal (or after a decline, whichever is later) |
| Banned from the chat or from class chats | Loses access at once; can't ask again until the ban is lifted or expires |
| Changes account email | Access pauses until the new address is verified and a moderator approves again |
| Email no longer verified | Access pauses |
| Term ends | Read-only 7 days after the last day; members keep reading |
| A year after the term | Messages, memberships and requests deleted; the chat is archived |
| Deletes account | Their messages are emptied for everyone; memberships, requests and blocks deleted |

## Safety

- **Filter** (`server/community/filter.ts`): deterministic, no model, no outside service. It *blocks* only unambiguous cases (selling answers or exam content, private calendar links, shared passwords, slurs, phishing, link shorteners, links to IP addresses or app installers) and tells the sender why; the text stays in the box. It *holds* borderline ones (payment links, invites to other groups, phone numbers, possible threats, the same text in several chats) for a moderator; the author sees "Waiting for review". Ordinary questions such as "Can someone explain Question 3?" pass. `class-chat.test.ts` covers both directions.
- **Limits:** 2,000 characters; 8 messages per 20 seconds in a chat and 200 an hour across chats per account; 10 requests, 30 reports and 5 notes to moderators a day; the same text again within 2 minutes is refused; a resend with the same key is stored once.
- **Reports:** every message has Report (six reasons, optional details, optional block). Three open reports from different members hold a message until a moderator looks.
- **Blocks:** hide that member's messages for the blocker only, in every chat; listed under Blocked.
- **Moderator actions:** release or remove held messages, remove a message, pause a member for 24 hours or 7 days, rename, remove, ban from the chat (with their messages if needed), pinned notice. Administrators can ban an address from all class chats for 7, 30 or 180 days or until lifted; the ban is stored as a keyed fingerprint of the address, so a new account with it is also refused.
- **Appeals:** Contact moderators from a declined, removed or ineligible state, or from chat details. These arrive under Reports. A banned student gets Appeal, which opens Class chats on the support page. A student with no matching chat gets Request a chat, which opens the same place.
- **Terms:** a new chat has no preselected term. Its dates must fit the named term (`datesFitTerm` in `lib/chat-policy.ts`), on the form and the server; an older chat is checked only when its dates change.
- **Activity log:** every staff decision, with actor and time (administrators).
- Links are plain text made clickable only for http and https, opened with `noopener noreferrer nofollow ugc`. No HTML or markdown is interpreted.

Before a pilot, assign a primary and backup reviewer to monitor the queue, handle urgent reports and test the published support address. Review [App Store guideline 1.2](https://developer.apple.com/app-store/review/guidelines/#user-generated-content) for filtering, reporting, timely response, blocking and contact information. Describe the moderation set-up and give App Review a test account in the review notes.

## Data and privacy

What is stored and for how long is in the [privacy policy](../src/app/privacy/page.tsx). Members see display names only. Moderators see school emails on requests and member lists in their chats. A changed email is flagged without sharing the replacement address. Chat responses are `Cache-Control: private, no-store` on the web, are never written to the iPhone app's offline copy, and are dropped on sign-out. Account export includes the student's own requests, memberships, messages and reports, and when they blocked someone, without the other student's name. A message that wasn't delivered stays in that browser tab's session storage under the account, chat and membership, so a refresh keeps it as "Not sent". It is never sent without Retry, and is deleted when it is sent, on leaving, on losing access and on sign-out (`lib/chat-unsent.ts`).

## Realtime and cost

Polling over the existing Postgres, no extra service. An open chat asks for changes every 3 seconds while the student is active, every 10 seconds after 2 minutes idle, every 20 seconds while waiting for approval, and backs off to 30 seconds on errors. Joining, rejoining or leaving checks again at once instead of finishing the current wait, and an answer from before the action is ignored. It stops when the page is hidden, the app is in the background or the chat is closed. Each poll checks the member's access and reads only what changed since the last sequence number the client saw, through indexes on room and sequence. Polling also checks for changes to the viewer’s block list, even if the room has no new messages. The chat list refreshes every 30 seconds while open. The scheduler's tick runs retention (`chatMaintenance`).

## Canvas

All admission is manual. Connecting Canvas, importing a syllabus, adding a GitHub repository and setting an environment variable cannot approve a request. The experimental adapter in `server/community/verification.ts` has isolated tests and no call from admission. Any future automated path needs school authorization and independent checks for identity, exact offering and section, current enrollment and revocation.

## Code map

| Part | Where |
|---|---|
| Tables | `chat_*` and `staff_roles` in `server/db/schema.ts`, migrations `drizzle/0011_class_chat.sql` and `drizzle/0012_chat_sections.sql` |
| Rules, limits | `server/community/constants.ts`, `lib/chat-policy.ts` |
| Access | `server/community/access.ts` |
| Rooms, requests | `server/community/rooms.ts` |
| Messages | `server/community/messages.ts` |
| Reports, blocks, contact | `server/community/safety.ts` |
| Staff review, moderation | `server/community/review.ts`, `admin.ts` |
| Retention, deletion, export | `server/community/cleanup.ts`, `account.ts` |
| Student API | `app/api/chats/**` |
| Staff API | `app/api/admin/chats/**` |
| Web | `app/(app)/chats`, `components/chat`, `app/(app)/admin`, `components/admin` |
| iOS | `Core/ChatModels.swift`, `Core/ChatStore.swift`, `Features/ClassChatsView.swift`, `ChatRoomView.swift`, `ChatSheets.swift` |
| Tests | `tests/integration/class-chat*.test.ts`, `tests/integration/migration-upgrade.test.ts`, `tests/integration/postgres-concurrency.test.ts`, `tests/e2e/chat.spec.ts` |
