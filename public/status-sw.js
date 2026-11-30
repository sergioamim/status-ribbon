self.addEventListener("push", (event) => {
  let message;
  try { message = event.data?.json(); } catch { return; }

  if (!message || typeof message.title !== "string" || !message.title.trim() || message.title.length > 256 ||
    typeof message.body !== "string" || !message.body.trim() || message.body.length > 1_024 ||
    typeof message.tag !== "string" || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(message.tag)) return;

  event.waitUntil(self.registration.showNotification(message.title, {
    body: message.body,
    tag: message.tag,
    icon: "/brand/status-pwa-192.png",
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL("/", self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const publicHome = windows.find((client) => client.url === target);
    if (publicHome && await publicHome.focus().catch(() => undefined)) return;
    await self.clients.openWindow(target);
  })());
});
