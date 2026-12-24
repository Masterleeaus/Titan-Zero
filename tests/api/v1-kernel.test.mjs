// Internal API v1 kernel (#1407): envelope, cursor, idempotency, rate limit and the OpenAPI contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { handlerFor, pageOf, readPage, listQuery } from '../../server/api/v1/kernel.ts';
import { createV1RateLimit } from '../../server/api/v1/rate-limit.ts';
import { buildOpenApi } from '../../server/api/v1/openapi.ts';
import { V1_ROUTES } from '../../server/api/v1/routes.ts';

const A = '11111111-1111-4111-8111-111111111111';
const KEY = '33333333-3333-4333-8333-333333333333';
function response() {
  const r = { code: 0, body: null, headers: {} };
  r.status = c => { r.code = c; return { json: b => { r.body = b; return r; } }; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  return r;
}
const request = (over = {}) => ({ user: { id: 'owner', companyId: A }, params: {}, query: {}, body: {}, header: () => undefined, ...over });
// The fake tenant transaction answers the role check, then runs the route.
const deps = (role = 'owner') => ({ authenticate: (q, s, n) => n(), rateLimit: (q, s, n) => n(), transact: async (co, work) => work({ query: async () => ({ rows: [{ role }] }) }) });
const route = (over = {}) => ({ method: 'get', path: '/x', operationId: 'x', summary: 'x', tag: 'X', response: z.object({ id: z.string() }), run: async () => ({ id: 'a' }), ...over });

test('single records come back as {data}; lists as {data, nextCursor}', async () => {
  let res = response();
  await handlerFor(route(), deps())(request(), res);
  assert.deepEqual([res.code, res.body], [200, { data: { id: 'a' } }]);
  res = response();
  await handlerFor(route({ list: true, run: async () => pageOf([{ id: 'a' }, { id: 'b' }], 2, 0) }), deps())(request(), res);
  assert.equal(res.code, 200);
  assert.deepEqual(res.body.data, [{ id: 'a' }, { id: 'b' }]);
  assert.equal(typeof res.body.nextCursor, 'string');
  assert.deepEqual(readPage({ cursor: res.body.nextCursor, limit: '2' }), { limit: 2, offset: 2 });
  res = response();
  await handlerFor(route({ list: true, run: async () => pageOf([{ id: 'a' }], 2, 0) }), deps())(request(), res);
  assert.equal(res.body.nextCursor, null);
});

test('strict input: unknown fields, bad cursors and missing Idempotency-Key are 400 with stable codes', async () => {
  let res = response();
  await handlerFor(route({ query: listQuery }), deps())(request({ query: { surprise: '1' } }), res);
  assert.deepEqual([res.code, res.body.code], [400, 'INVALID_REQUEST']);
  for (const cursor of ['nope', Buffer.from('{"o":-1}').toString('base64url'), Buffer.from('{"o":200001}').toString('base64url')]) {
    res = response();
    await handlerFor(route({ query: listQuery, run: async (c, co, i) => { readPage(i.query); return { id: 'a' }; } }), deps())(request({ query: { cursor } }), res);
    assert.deepEqual([res.code, res.body.code], [400, 'INVALID_CURSOR']);
  }
  res = response();
  await handlerFor(route({ method: 'post', idempotent: true }), deps())(request(), res);
  assert.deepEqual([res.code, res.body.code], [400, 'IDEMPOTENCY_KEY_REQUIRED']);
  let seen;
  res = response();
  await handlerFor(route({ method: 'post', idempotent: true, run: async (c, co, i) => { seen = i.idempotencyKey; return { id: 'a' }; } }), deps())(request({ header: n => n === 'idempotency-key' ? KEY.toUpperCase() : undefined }), res);
  assert.deepEqual([res.code, seen], [200, KEY]);
  for (const limit of ['0', '101', '1.5']) assert.equal(listQuery.safeParse({ limit }).success, false);
});

test('sign-in, company and role come from the token; members are refused', async () => {
  let res = response();
  await handlerFor(route(), deps())(request({ user: undefined }), res);
  assert.equal(res.code, 401);
  res = response();
  await handlerFor(route(), deps())(request({ user: { id: 'owner' } }), res);
  assert.equal(res.code, 403);
  res = response();
  await handlerFor(route(), deps('member'))(request(), res);
  assert.equal(res.code, 403);
  res = response();
  await handlerFor(route({ requiredRole: 'owner' }), deps('admin'))(request(), res);
  assert.equal(res.code, 403);
  res = response();
  await handlerFor(route({ requiredRole: 'member' }), deps('member'))(request(), res);
  assert.equal(res.code, 200, 'member routes admit staff');
  res = response();
  await handlerFor(route({ requiredRole: 'member' }), deps(null))(request(), res);
  assert.equal(res.code, 403, 'but not someone without a current membership');
  res = response();
  await handlerFor(route({ run: async () => null }), deps())(request(), res);
  assert.equal(res.code, 404);
});

test('rate limit is per business and person, with Retry-After', () => {
  let now = 0;
  const limit = createV1RateLimit({ perMinute: 2, now: () => now });
  const hit = (companyId, id = 'u') => { const res = response(); let passed = false; limit({ user: { companyId, id } }, res, () => { passed = true; }); return { passed, res }; };
  assert.equal(hit(A).passed, true); assert.equal(hit(A).passed, true);
  const blocked = hit(A);
  assert.equal(blocked.passed, false); assert.equal(blocked.res.code, 429); assert.equal(blocked.res.body.code, 'RATE_LIMITED'); assert.equal(blocked.res.headers['Retry-After'], '60');
  assert.equal(hit('22222222-2222-4222-8222-222222222222').passed, true, 'another business has its own window');
  assert.equal(hit(A, 'other').passed, true, 'another person has their own window');
  now = 60000;
  assert.equal(hit(A).passed, true);
});

test('the OpenAPI document covers every v1 route and the committed copy matches the code', () => {
  const doc = buildOpenApi(V1_ROUTES);
  assert.equal(doc.openapi, '3.1.0');
  const ids = new Set();
  for (const r of V1_ROUTES) {
    const path = '/api/v1' + r.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
    const op = doc.paths[path]?.[r.method];
    assert.ok(op, `${r.method} ${path} documented`);
    assert.ok(!ids.has(r.operationId), `unique operationId ${r.operationId}`); ids.add(r.operationId);
    assert.ok(op.responses['200'].content['application/json'].schema.properties.data);
    for (const code of ['400', '401', '403', '404', '409', '429']) assert.ok(op.responses[code], `${r.operationId} documents ${code}`);
    if (r.idempotent) assert.ok(op.parameters.some(p => p.in === 'header' && p.name === 'Idempotency-Key' && p.required));
    for (const name of (r.path.match(/:([A-Za-z0-9_]+)/g) ?? []).map(s => s.slice(1))) assert.ok(op.parameters.some(p => p.in === 'path' && p.name === name), `${r.operationId} path parameter ${name}`);
  }
  const committed = JSON.parse(readFileSync(new URL('../../docs/api/openapi-v1.json', import.meta.url), 'utf8'));
  assert.deepEqual(committed, doc, 'docs/api/openapi-v1.json is stale: run node --experimental-transform-types scripts/build-openapi-v1.mjs');
});

test('onCommit work runs only after a committed 2xx answer, never after a failed or rolled-back request', async () => {
  const res = () => { const r = response(); r.statusCode = 200; const status = r.status; r.status = c => { r.statusCode = c; return status(c); }; return r; };
  const order = [];
  const committing = { authenticate: (q, s, n) => n(), rateLimit: (q, s, n) => n(),
    transact: async (co, work) => { const out = await work({ query: async () => ({ rows: [{ role: 'owner' }] }) }); order.push('commit'); return out; } };
  let r = res();
  await handlerFor(route({ run: async (c, co, i) => { i.onCommit(() => order.push('notify')); return { id: 'a' }; } }), committing)(request(), r);
  assert.deepEqual([r.statusCode, order], [200, ['commit', 'notify']]);
  order.length = 0; r = res();
  await handlerFor(route({ run: async (c, co, i) => { i.onCommit(() => order.push('notify')); throw new Error('boom'); } }), committing)(request(), r);
  assert.equal(r.statusCode, 500); assert.deepEqual(order, []);
  order.length = 0; r = res();
  const failingCommit = { ...committing, transact: async (co, work) => { await work({ query: async () => ({ rows: [{ role: 'owner' }] }) }); throw new Error('commit failed'); } };
  await handlerFor(route({ run: async (c, co, i) => { i.onCommit(() => order.push('notify')); return { id: 'a' }; } }), failingCommit)(request(), r);
  assert.equal(r.statusCode, 500); assert.deepEqual(order, []);
  // A throwing notifier never changes the committed answer.
  r = res();
  await handlerFor(route({ run: async (c, co, i) => { i.onCommit(() => { throw new Error('bridge down'); }); return { id: 'a' }; } }), committing)(request(), r);
  assert.deepEqual([r.statusCode, r.body], [200, { data: { id: 'a' } }]);
});
