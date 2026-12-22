# Due Reminder for iPhone and iPad

A native SwiftUI app that uses the same server and the same account as the web app, so a task done on
the phone is done on the web and the reverse. It follows the web app's mobile pages: Today, Upcoming,
Calendar, Tasks and More (Review, Sources, Notifications, Courses, Settings), with the same colors and
course pigments, the tree mark, and bundled DM Sans.

## Run it

1. Start the web app on this Mac (`npm run local` or `npm start` from the repository root). It listens on
   `http://127.0.0.1:3000`.
2. Open `ios/DueReminder.xcodeproj` in Xcode 27 or later, choose an iPhone simulator, and press Run.
3. Sign in with your Due Reminder account or create one.

Debug builds talk to `http://127.0.0.1:3000`, which the simulator reaches on the Mac. To use another server
(a real iPhone on the same Wi-Fi, or a deployed `https` address), set `DR_SERVER` in the scheme's Run
environment, for example `http://192.168.1.20:3000`. The app never shows the server address.

```bash
xcodebuild -project ios/DueReminder.xcodeproj -scheme DueReminder -destination "platform=iOS Simulator,name=iPhone 17 Pro" -derivedDataPath .data/ios-build build
```

## Before TestFlight or the App Store

1. **Server.** Deploy the web app over `https`, then set the `DR_SERVER_URL` build setting for the Release
   configuration (target DueReminder → Build Settings). Device Release builds check that this setting is a public HTTPS origin.
2. **Identity.** Under Signing & Capabilities choose your team and change the bundle ID
   (`app.duereminder.ios`) to one you own.
3. **Privacy policy URL.** The server serves it at `/privacy`. Set `PRIVACY_CONTACT` in the server's
   environment so the page lists a contact address, and use `https://<your server>/privacy` in App Store
   Connect.
4. **App Privacy answers** in App Store Connect should match `DueReminder/PrivacyInfo.xcprivacy`: email
   address, name, account ID, emails or text messages, other user content, performance data, other diagnostic data and other data types, linked to the user, used for app functionality, no tracking.
5. **App Review.** Supply a dedicated regular review account in App Review Information.
6. **Xcode.** Archive with Xcode 27 or later: from April 2027 App Store Connect requires the iOS 27 SDK.

Already in place: account deletion inside the app (Settings › Delete account), the privacy manifest
(UserDefaults reason CA92.1), `ITSAppUsesNonExemptEncryption = NO` (standard HTTPS only), a 1024 px app
icon without transparency, a launch screen that follows light and dark, and no third-party SDKs.

## How it works

- **API.** It calls the same JSON endpoints as the web pages (`/api/dashboard`, `/api/tasks`, `/api/imports`,
  `/api/integrations`, `/api/settings`…). Types in `DueReminder/Core/Models.swift` mirror `src/lib/types.ts`,
  and `Core/TaskRules.swift` ports the date, overdue and grouping rules from `src/lib/tasks.ts`.
- **Sign-in.** The server's session cookie is read once and kept in the iOS Keychain (this device only,
  readable after first unlock so background refresh works) and sent with each request. Passwords are never
  stored by the app.
- **Reminders.** "Reminders on this iPhone" schedules local notifications from the same reminder rules as the
  server: task, then course, then account default; done tasks and muted courses never remind; the soonest 60
  are kept (iOS allows 64). Rebuilds never overlap, use intervals so a time-zone change doesn't move them,
  and also remove reminders already shown for tasks that are now done. They run when tasks change, when the
  app opens, and in background refresh, so they arrive with the app closed and need no Apple push setup.
  A reminder has a **Mark done** button that opens the app so a connection error can be shown.
- **Offline.** The last copy of each page is saved in Caches (encrypted by iOS until first unlock, not backed
  up, deleted on sign-out). Without a connection the app shows it with an "Offline" line and a Retry button;
  changes need the connection.
- **Imports.** Files from the Files app (syllabus PDFs, `.ics`, `.eml`, CSV/TSV) and pasted text go to Review,
  as on the web. Canvas feed links, websites and Google Sheets links are sent to the server, which stores and
  checks them. Requests that make the server do slow work (a scanned PDF, a large feed) wait up to 3 minutes.
- **Accessibility.** All text follows the iPhone's Text Size setting, including accessibility sizes. Rows are
  buttons with labels and hints for VoiceOver, and confirmations are announced.

## Development checks

Debug builds accept launch settings for screenshots and checks without tapping (release builds ignore them):

```bash
SIMCTL_CHILD_DR_SERVER=http://127.0.0.1:3100 SIMCTL_CHILD_DR_DEMO=1 SIMCTL_CHILD_DR_TAB=calendar xcrun simctl launch booted app.duereminder.ios
```

`DR_PAGE` opens review, sources, notifications or settings; `DR_TASK=first` opens a task;
`scripts/local-review.sh start`, then `scripts/local-review.sh ios iphone` or `ios ipad`, opens the app signed in to a made-up account
(`WHO=classmate`, `banned`, `outsider` or `admin` for the others). `ios-test iphone` and `ios-test ipad` tap through class chats and
the calendar (`ios/Checks/ReviewUI`), one device at a time. Both use their own "DR Review" simulators, known by the ids recorded in `.data/review` when the script creates them; no other device is touched.

`DR_SELFTEST=1` (with `--console-pty`) runs the app's own actions against the server after sign-in and prints
PASS/FAIL for each: quick add, done and undo, date change, delete and undo, reminder planning and wording,
Mark done from a notification, notifications, review, sources, terms, settings and forgot password.
`DR_SELFTEST_DELETE=1` also deletes the (demo) account at the end and checks the session is gone.

## Not done yet

- **Push from the server.** Server alerts (a deadline moved during a sync, a source failing) appear in
  Notifications when you open the app. Delivering them as iOS push needs APNs keys on the server and a
  server-side sender. Local reminders cover due dates.
- **Gmail and Canvas OAuth** are connected from the web app, where Google's and Canvas's sign-in pages run.
  They then sync for the phone too.
- **Editing an item in Review** (title or date before adding it) is web-only; on iPhone you include or exclude
  items and fix them afterwards in the task.
- **Widgets and Siri shortcuts** are not built.
- English and US date formats only, like the web app.
