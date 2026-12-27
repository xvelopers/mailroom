// Keep mail, project identifiers and sender details off the lock screen.
function inboxPath(value) {
  return typeof value === 'string' && /^\/p\/[a-z0-9][a-z0-9._-]*\/inbox\/[A-Za-z0-9_-]+$/.test(value) ? value : '/';
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('push', (event) => {
  let path = '/';
  try {
    path = inboxPath(event.data?.json()?.path);
  } catch {
    // Empty or malformed payloads still require a visible notification.
  }
  event.waitUntil(self.registration.showNotification('Mailroom', {
    body: 'You have a new inbox message.',
    icon: '/assets/mailroom.svg',
    data: { path },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(inboxPath(event.notification.data?.path), self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find((client) => client.url === url);
    if (existing) await existing.focus();
    else await self.clients.openWindow(url);
  })());
});
