/* Service worker – מאפשר להתקין את דף הניהול כאפליקציה ולקבל התראות. לא שומר נתונים במטמון, הכל תמיד עדכני */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:sans-serif;text-align:center;padding:60px 20px;direction:rtl"><h2>אין חיבור לאינטרנט</h2><p>האפליקציה תחזור לעבוד כשהחיבור יחזור.</p></body>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});

/* התראות */
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch (err) { m = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(m.title || 'ניהול צילום', {
    body: m.body || '', icon: 'icon-192.png', badge: 'icon-192.png', dir: 'rtl', lang: 'he',
    tag: m.tag || undefined, renotify: !!m.tag && !m.silent, silent: !!m.silent, data: { url: m.url || 'admin.html' },
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || 'admin.html', self.registration.scope).href;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if (c.url.startsWith(self.registration.scope)) { await c.focus(); try { await c.navigate(url); } catch (err) { c.postMessage({ goto: url }); } return; }
    }
    await self.clients.openWindow(url);
  })());
});
