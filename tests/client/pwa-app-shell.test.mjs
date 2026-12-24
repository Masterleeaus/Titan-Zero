import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {canRegisterServiceWorker,registerServiceWorker,purgePwaCaches,PWA_CACHE_PREFIX,SERVICE_WORKER_URL} from '../../client/src/lib/pwa.ts';

const root = new URL('../../', import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), 'utf8');
const ORIGIN = 'https://titanzero.pro';

// Minimal CacheStorage keyed by URL path, enough to run the worker's own code.
function fakeCaches() {
  const stores = new Map();
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    const key = (r) => new URL(typeof r === 'string' ? r : r.url, ORIGIN).pathname + new URL(typeof r === 'string' ? r : r.url, ORIGIN).search;
    return {
      match: async (r) => store.get(key(r)),
      put: async (r, res) => { store.set(key(r), res); },
      addAll: async (list) => { for (const url of list) store.set(key(url), fakeResponse(url)); },
      keys: async () => [...store.keys()].map((url) => ({url: ORIGIN + url})),
      delete: async (r) => store.delete(key(r)),
    };
  };
  return {
    stores,
    open,
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    match: async (r) => {
      for (const name of stores.keys()) { const hit = await (await open(name)).match(r); if (hit) return hit; }
      return undefined;
    },
  };
}

function fakeResponse(body, {ok = true, type = 'basic', cacheControl = ''} = {}) {
  return {body, ok, type, headers: {get: (h) => (h.toLowerCase() === 'cache-control' ? cacheControl : null)}, clone() { return this; }};
}

function loadWorker({network} = {}) {
  const listeners = {};
  const caches = fakeCaches();
  const fetched = [];
  const self = {
    location: {origin: ORIGIN},
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: async () => {},
    clients: {claim: async () => {}},
  };
  const fetch = async (request) => {
    const url = typeof request === 'string' ? request : request.url;
    fetched.push(new URL(url, ORIGIN).pathname);
    if (network) return network(url);
    return fakeResponse('net:' + url);
  };
  vm.runInNewContext(read('client/public/sw.js'), {self, caches, fetch, URL, Promise, console});
  const run = async (type, event) => {
    const waits = [];
    let responded;
    listeners[type]({...event, waitUntil: (p) => waits.push(p), respondWith: (p) => { responded = p; }});
    await Promise.all(waits);
    return responded === undefined ? undefined : await responded;
  };
  const get = (path, mode = 'cors') => run('fetch', {request: {method: 'GET', url: ORIGIN + path, mode}});
  return {caches, fetched, run, get, listeners};
}

test('manifest makes an installable standalone app scoped to the app', () => {
  const manifest = JSON.parse(read('client/public/manifest.webmanifest'));
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.scope, '/');
  assert.match(manifest.start_url, /^\/app/);
  const sizes = manifest.icons.map((i) => `${i.sizes}:${i.purpose}`);
  for (const want of ['192x192:any', '512x512:any', '192x192:maskable', '512x512:maskable']) assert.ok(sizes.includes(want), want);
  for (const icon of manifest.icons) assert.ok(fs.existsSync(new URL('client/public' + icon.src, root)), icon.src);
  const html = read('client/index.html');
  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(html, /name="theme-color"/);
  assert.match(html, /rel="apple-touch-icon"/);
});

test('worker caches the shared shell on install and never business data', async () => {
  const w = loadWorker();
  await w.run('install', {});
  const shell = [...w.caches.stores.get('tz-shell-v1-shell').keys()];
  assert.deepEqual(shell.sort(), ['/favicon.png', '/manifest.webmanifest', '/offline.html', '/pwa-icons/icon-192.png', '/pwa-icons/icon-512.png']);
  for (const path of ['/api/business/jobs', '/api', '/invoice-view/12/tok', '/embed/x', '/widget/loader.js', '/uploads/c1/logo.png', '/audio/a.mp3']) {
    assert.equal(await w.get(path), undefined, `${path} must not be intercepted`);
    assert.equal(await w.get(path, 'navigate'), undefined, `${path} navigation must not be intercepted`);
  }
  assert.equal(await w.run('fetch', {request: {method: 'POST', url: ORIGIN + '/app', mode: 'navigate'}}), undefined);
  assert.equal(await w.get('/whatever.json'), undefined);
  assert.equal(await w.run('fetch', {request: {method: 'GET', url: 'https://other.example/assets/a.js', mode: 'cors'}}), undefined);
});

test('navigations go to the network and fall back to the offline page only when it fails', async () => {
  let online = true;
  const w = loadWorker({network: (url) => { if (!online) throw new TypeError('offline'); return fakeResponse('net:' + url); }});
  await w.run('install', {});
  assert.equal((await w.get('/app', 'navigate')).body, 'net:' + ORIGIN + '/app');
  online = false;
  assert.equal((await w.get('/app/my-visits', 'navigate')).body, '/offline.html');
  // A page a business saw is never stored for replay.
  assert.ok(![...w.caches.stores.values()].some((store) => store.has('/app') || store.has('/app/my-visits')));
});

test('only plain, public build assets are cached', async () => {
  const w = loadWorker({network: (url) => {
    if (url.includes('private')) return fakeResponse(url, {cacheControl: 'private, max-age=60'});
    if (url.includes('missing')) return fakeResponse(url, {ok: false});
    return fakeResponse(url, {cacheControl: 'public, max-age=31536000, immutable'});
  }});
  await w.get('/assets/index-abc.js');
  await w.get('/assets/index-abc.js');
  assert.equal(w.fetched.filter((p) => p === '/assets/index-abc.js').length, 1, 'second load comes from cache');
  await w.get('/assets/private-1.js');
  await w.get('/assets/missing-1.js');
  assert.equal(await w.get('/assets/index-abc.js?companyId=7'), undefined, 'query strings are not cached');
  assert.deepEqual([...w.caches.stores.get('tz-shell-v1-assets').keys()], ['/assets/index-abc.js']);
});

test('purge message empties every cache the worker owns and leaves others alone', async () => {
  const w = loadWorker();
  await w.run('install', {});
  await w.get('/assets/a.js');
  await w.caches.open('someone-else');
  let reply;
  await w.run('message', {origin: ORIGIN, data: {type: 'purge'}, ports: [{postMessage: (m) => { reply = m; }}]});
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(await w.caches.keys(), ['someone-else']);
  assert.equal(reply?.type, 'purged');
  // A message from another origin does nothing.
  await w.get('/assets/b.js');
  await w.run('message', {origin: 'https://evil.example', data: {type: 'purge'}, ports: []});
  assert.ok((await w.caches.keys()).includes('tz-shell-v1-assets'));
});

test('activate drops older versions of this app only', async () => {
  const w = loadWorker();
  await w.caches.open('tz-shell-v0-shell');
  await w.caches.open('other-app');
  await w.run('install', {});
  await w.run('activate', {});
  assert.deepEqual((await w.caches.keys()).sort(), ['other-app', 'tz-shell-v1-shell']);
});

test('two businesses on one device: sign-out and company switch leave nothing for the next session', async () => {
  const w = loadWorker();
  await w.run('install', {});
  // Business A's owner uses the app, then signs out; business B's staff member signs in on the same phone.
  await w.get('/assets/index-a.js');
  const page = {
    navigator: {serviceWorker: {controller: {postMessage: (m) => w.run('message', {origin: ORIGIN, data: m, ports: []})}}},
    caches: {keys: () => w.caches.keys(), delete: (n) => w.caches.delete(n)},
  };
  await purgePwaCaches(page);
  assert.deepEqual(await w.caches.keys(), []);
  // Same again on a company switch, and nothing ever held a business response.
  await w.run('install', {});
  await w.get('/api/business/customers');
  await purgePwaCaches(page);
  assert.deepEqual(await w.caches.keys(), []);
  assert.ok(!w.fetched.includes('/api/business/customers'), 'business data never passes through the worker');
});

test('sign-out and company switch call the purge', () => {
  assert.match(read('client/src/lib/auth-storage.ts'), /clearAuth\(\): boolean \{\s*void purgePwaCaches\(\);/);
  assert.match(read('client/src/lib/team-auth.ts'), /purgePwaCaches\(\)/);
  assert.match(read('client/src/components/CompanySwitcher.tsx'), /await purgePwaCaches\(\);[\s\S]*?location\.reload\(\)/);
  assert.match(read('client/src/main.tsx'), /registerServiceWorker\(import\.meta\.env\.PROD\)/);
});

test('page helpers register only in production over https and never throw', async () => {
  const registered = [];
  const ok = {navigator: {serviceWorker: {register: async (url, o) => { registered.push([url, o.scope]); }}}, location: {protocol: 'https:', hostname: 'titanzero.pro', pathname: '/app'}};
  assert.equal(canRegisterServiceWorker(false, ok), false);
  assert.equal(canRegisterServiceWorker(true, {...ok, location: {protocol: 'http:', hostname: 'titanzero.pro', pathname: '/'}}), false);
  assert.equal(canRegisterServiceWorker(true, {...ok, location: {protocol: 'http:', hostname: 'localhost', pathname: '/'}}), true);
  assert.equal(canRegisterServiceWorker(true, {...ok, location: {protocol: 'https:', hostname: 'titanzero.pro', pathname: '/invoice-view/1/t'}}), false);
  assert.equal(canRegisterServiceWorker(true, {location: ok.location}), false);
  assert.equal(await registerServiceWorker(true, ok), true);
  assert.deepEqual(registered, [[SERVICE_WORKER_URL, '/']]);
  assert.equal(await registerServiceWorker(true, {...ok, navigator: {serviceWorker: {register: async () => { throw new Error('blocked'); }}}}), false);
  await purgePwaCaches({});
  await purgePwaCaches({navigator: {serviceWorker: {controller: {postMessage: () => { throw new Error('x'); }}}}, caches: {keys: async () => { throw new Error('y'); }}});
  const deleted = [];
  await purgePwaCaches({caches: {keys: async () => [PWA_CACHE_PREFIX + 'v1-shell', 'other'], delete: async (n) => deleted.push(n)}});
  assert.deepEqual(deleted, [PWA_CACHE_PREFIX + 'v1-shell']);
});
