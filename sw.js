/* Service worker מינימלי – מאפשר להתקין את דף הניהול כאפליקציה. לא שומר נתונים במטמון, הכל תמיד עדכני */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:sans-serif;text-align:center;padding:60px 20px;direction:rtl"><h2>אין חיבור לאינטרנט</h2><p>האפליקציה תחזור לעבוד כשהחיבור יחזור.</p></body>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
