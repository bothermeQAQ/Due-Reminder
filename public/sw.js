/* Due Reminder service worker — receives Web Push reminders even when no tab is open. */
self.addEventListener("push", (event) => {
  let data = { title: "Due Reminder", body: "You have an update.", url: "/notifications" };
  try {
    data = Object.assign(data, event.data ? event.data.json() : {});
  } catch (_) {}
  event.waitUntil(self.registration.showNotification(data.title, { body: data.body, tag: data.tag, data: { url: data.url || "/notifications" }, icon: "/brand/due-reminder-192.png", badge: "/brand/badge.png" }));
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
