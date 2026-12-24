/* Titan Zero installable app shell (#788).
 *
 * Caches only what every business shares: the offline page, the manifest, icons and hashed build assets under
 * /assets/. Business data never enters a cache: /api, invoice links, embed and widget frames and uploads are not
 * intercepted at all, and page navigations go to the network (the offline page is shown only when it fails).
 * The app posts {type: 'purge'} on sign-out and company switch, which empties every cache this worker owns.
 */
const VERSION = 'tz-shell-v1';
const SHELL_CACHE = VERSION + '-shell';
const ASSET_CACHE = VERSION + '-assets';
const OFFLINE_URL = '/offline.html';
const SHELL = [OFFLINE_URL, '/manifest.webmanifest', '/pwa-icons/icon-192.png', '/pwa-icons/icon-512.png', '/favicon.png'];
// Never intercepted: business data, secure links, frames and anything a business uploads.
const BYPASS = [/^\/api(\/|$)/, /^\/invoice-view(\/|$)/, /^\/embed(\/|$)/, /^\/widget(\/|$)/, /^\/uploads(\/|$)/, /^\/audio(\/|$)/];
const MAX_ASSETS = 120;

function ownCache(name) {
  return name.startsWith('tz-shell-');
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => ownCache(n) && n !== SHELL_CACHE && n !== ASSET_CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

async function purge() {
  const names = await caches.keys();
  await Promise.all(names.filter(ownCache).map((n) => caches.delete(n)));
}

self.addEventListener('message', (event) => {
  if (event.origin && event.origin !== self.location.origin) return;
  const data = event.data;
  if (data && data.type === 'purge') {
    const done = purge();
    if (event.waitUntil) event.waitUntil(done);
    if (event.ports && event.ports[0]) done.then(() => event.ports[0].postMessage({ type: 'purged' }));
  }
});

async function trimAssets(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_ASSETS; i++) await cache.delete(keys[i]);
}

async function assetFirst(request) {
  const cache = await caches.open(ASSET_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  // Only complete, same-origin, publicly cacheable responses; build assets carry no business data.
  const control = response.headers.get('Cache-Control') || '';
  if (response.ok && response.type === 'basic' && !/no-store|private/i.test(control)) {
    await cache.put(request, response.clone());
    await trimAssets(cache);
  }
  return response;
}

async function navigate(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const offline = await caches.match(OFFLINE_URL);
    if (offline) return offline;
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (BYPASS.some((pattern) => pattern.test(url.pathname))) return;
  if (request.mode === 'navigate') {
    event.respondWith(navigate(request));
    return;
  }
  if (url.pathname.startsWith('/assets/') && !url.search) {
    event.respondWith(assetFirst(request));
    return;
  }
  if (SHELL.includes(url.pathname)) {
    event.respondWith(caches.match(request).then((hit) => hit || fetch(request)));
  }
  // Everything else goes to the network untouched.
});
