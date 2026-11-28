# Reminder delivery

Settings → Notifications controls channels, lead times, deadline changes, overdue alerts and the daily digest. Use the channel's test button to check a recipient. Local SMTP tests use a capture server. External email requires a configured sender and reachable SMTP service.

| Environment | Expected behavior |
|---|---|
| Local preview, Mac awake | A long-lived Node process runs the scheduler every 30 seconds in this preview. Closing a tab allows the server to continue working. Sleep, logout or stopping the process interrupts it. |
| Long-lived hosting | Use one worker running npm run worker, or enable the in-process scheduler on an always-running web service. Keep PostgreSQL available and persist its encryption key separately. |
| Request-driven hosting | Arrange an external schedule for the authenticated /api/cron/tick route. The tick frequency bounds reminder latency. |
| Web Push | Requires HTTPS or localhost, permission, VAPID keys, a browser subscription, a reachable push provider and OS notification support. Browser-closed delivery remains unverified. |

The database lease and delivery claims protect competing workers. Tests use two independent PostgreSQL pools and a local SMTP receiver. Completing a task stops applicable reminders. A changed deadline can schedule a new reminder. The digest is keyed by local day. After an outage the scheduler selects the applicable remaining lead time. External delivery is retried up to three attempts with backoff. A process crash after provider acceptance but before recording success can duplicate delivery when the stale claim is retried.

Chrome was given notification permission through browser automation and registered the real service worker. No live subscription was returned in the observed 45-second window. Provider delivery, operating-system display and full browser shutdown remain open. Keep another reminder for critical exams until a test reaches your device.
