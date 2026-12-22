/* A push can be queued before sign-out and arrive after someone else signs in. Check the
 * current session and the original subscription before showing any private content. */
async function showReminder(event) {
  try {
    const data = event.data?.json();
    const subscription = await self.registration.pushManager.getSubscription();
    if (!subscription || !data) return;
    const response = await fetch("/api/push/status", {
      method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subscription: subscription.toJSON(), subscriptionId: data.subscriptionId }),
    });
    if (!response.ok || (await response.json()).enabled !== true) return;
    // Older deliveries have no binding ID, so never quote their contents or open a private link.
    const message = data.subscriptionId ? data : { title: "Due Reminder", body: "You have an update." };
    await self.registration.showNotification(message.title, { body: message.body, tag: message.tag, data: { url: message.url || "/notifications" }, icon: "/brand/due-reminder-192.png", badge: "/brand/badge.png" });
  } catch {
    // No active session or no reliable confirmation: keep the reminder in the app.
  }
}

self.addEventListener("push", (event) => {
  event.waitUntil(showReminder(event));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/notifications";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) if ("focus" in c) return c.navigate(url).then((w) => w && w.focus());
      return self.clients.openWindow(url);
    }),
  );
});
