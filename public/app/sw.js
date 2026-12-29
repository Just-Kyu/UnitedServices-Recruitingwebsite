/* Shows notifications while the site is closed, and opens the right page when
 * one is tapped. It keeps nothing and never touches the pages themselves. */
self.addEventListener('push', function (e) {
  var m = {};
  try { m = e.data.json(); } catch (x) { /* shown without its words */ }
  e.waitUntil(self.registration.showNotification(m.title || 'United Services', {
    body: m.body || 'Something new in your account.', tag: m.tag || 'news', renotify: true,
    icon: 'icon-192.png', data: { url: m.url || '/app/login' }
  }));
});
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = new URL(e.notification.data.url, self.location.origin);
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(function (l) {
    var page = function (u) { return u.replace(/\.html$/, ''); };
    var open = l.filter(function (c) { return page(new URL(c.url).pathname) === page(url.pathname); })[0];
    if (!open) return self.clients.openWindow(url.href);
    return open.focus().then(function (c) { return c.navigate(url.href); });
  }));
});
