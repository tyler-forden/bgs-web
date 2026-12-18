// Board Game Sandbox — service worker.
//
// Caches ONLY the app shell (the pages, scripts, styles and static
// assets), so the sandbox installs and opens fast. It NEVER
// intercepts /api/ traffic: sync, state and actions always go to the
// server live — a cached game state would be a wrong game state.
//
// The cache name carries a build stamp (__BGS_BUILD__), substituted
// by worker/build-web-assets.mjs when the deploy bundle is built, so
// every deploy's shell replaces the last one's cleanly: the new
// worker installs in the background, activates, deletes the old
// caches and claims the clients — no forced reload, nothing touches
// an in-progress game (drafts live in localStorage, state on the
// server; the new shell simply serves the next navigation).

const CACHE = 'bgs-shell-__BGS_BUILD__';

const SHELL = [
  '/',
  '/index.html',
  '/games.html',
  '/join.html',
  '/create.html',
  '/name.html',
  '/gallery.html',
  '/lab.html',
  '/editor.html',
  '/token.html',
  '/style.css',
  '/manifest.webmanifest',
  '/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/accordion.js',
  '/api.js',
  '/app.js',
  '/boardenv.js',
  '/boardview.js',
  '/engine.js',
  '/gallery.js',
  '/games.js',
  '/gameslist.js',
  '/ghost.js',
  '/join.js',
  '/create.js',
  '/editor.js',
  '/setup-diff.js',
  '/lab.js',
  '/lab-data.js',
  '/menu.js',
  '/name.js',
  '/optimistic.js',
  '/playback.js',
  '/polling.js',
  '/render.js',
  '/timefmt.js',
  '/url-params.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        // One missing file must not sink the whole install.
        Promise.allSettled(SHELL.map((url) => cache.add(url)))
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('bgs-shell-') && key !== CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;
  // The API is always live — never cached, never served from cache.
  if (url.pathname.startsWith('/api/')) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(event.request, { ignoreSearch: true });
      if (hit) return hit;
      const response = await fetch(event.request);
      if (response && response.ok) {
        cache.put(event.request, response.clone());
      }
      return response;
    })()
  );
});

// --- Push (Phase 2): turn-pass notifications -------------------------------
// The server sends an encrypted JSON payload {title, body, url} when
// play passes to this device's player (see shared/push.js). Tapping
// the notification opens the table as that user — or focuses the
// already-open tab and navigates it.

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = data.title || 'Board Game Sandbox';
  // The payload's url is a same-origin absolute path (/?table=…&user=…).
  // Resolve it to a full absolute URL against this worker's scope NOW
  // and store that on the notification: the tap handler then always
  // works with an absolute, same-origin, in-scope target —
  // WindowClient.navigate() rejects relative URLs in some browsers
  // (the failure used to be swallowed, and the tap then just focused
  // whatever window came first, e.g. a browser tab), and an absolute
  // in-scope URL is what lets Android route the tap into the
  // installed app (Tyler, 17 Dec 2026).
  let target = '/games.html';
  try {
    target = new URL(data.url || '/games.html', self.registration.scope).href;
  } catch { /* keep the fallback */ }
  const options = {
    body: data.body || 'Your move',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: target },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let target;
  try {
    target = new URL(
      (event.notification.data && event.notification.data.url) || '/games.html',
      self.registration.scope
    );
  } catch {
    return;
  }
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const sameOrigin = windows.filter((win) => {
        try { return new URL(win.url).origin === target.origin; } catch { return false; }
      });
      // A window already showing this table: just focus it.
      const onTarget = sameOrigin.find((win) => win.url === target.href);
      if (onTarget && 'focus' in onTarget) return onTarget.focus();
      // Any other app window: navigate it to the table, then focus.
      const appWindow = sameOrigin.find((win) => 'focus' in win);
      if (appWindow) {
        if ('navigate' in appWindow) {
          try { await appWindow.navigate(target.href); } catch { /* the window went away */ }
        }
        try { return await appWindow.focus(); } catch { /* fall through to a fresh window */ }
      }
      // Nothing open: openWindow with an absolute, in-scope URL —
      // an installed app whose scope covers it takes the tap.
      return self.clients.openWindow(target.href);
    })()
  );
});
