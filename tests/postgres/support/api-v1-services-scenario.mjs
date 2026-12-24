// Internal API v1 (#1407) services scenario; run by tenant-postgres-api-v1-services.test.mjs through tsx.
// Real JWT sign-in, roles, two-business isolation, cursor lists, Idempotency-Key replay and the OpenAPI route.
import assert from 'node:assert/strict';
import { A, B, startApiV1 } from './api-v1-fixture.mjs';

const service = (name, extra = {}) => ({ name, pricingMode: 'fixed', rateCents: 8500, currency: 'AUD', durationMinutes: 60, ...extra });
const { db, call, token, owner, admin, member, other, key, close } = await startApiV1();
try {
  // Sign-in and role.
  assert.equal((await call('GET', '/services')).status, 401);
  assert.equal((await call('GET', '/openapi.json')).status, 401);
  assert.equal((await call('GET', '/services', member)).status, 403);
  assert.equal((await call('GET', '/services', token('a-owner', B))).status, 403, 'a token for a business the person does not belong to');

  // Idempotent create: same key and body returns the same service once; a reused key with other fields conflicts.
  assert.equal((await call('POST', '/services', owner, service('Regular clean'))).body.code, 'IDEMPOTENCY_KEY_REQUIRED');
  const k = key();
  const first = await call('POST', '/services', owner, service('Regular clean'), { 'Idempotency-Key': k });
  assert.equal(first.status, 200); assert.equal(first.body.data.id, k); assert.equal(first.body.data.companyId, A);
  const replay = await call('POST', '/services', owner, service('Regular clean'), { 'Idempotency-Key': k });
  assert.deepEqual(replay.body.data, first.body.data);
  const reused = await call('POST', '/services', owner, service('Deep clean'), { 'Idempotency-Key': k });
  assert.deepEqual([reused.status, reused.body.code], [409, 'IDEMPOTENCY_KEY_REUSED']);
  assert.equal((await call('POST', '/services', owner, { ...service('X'), surprise: true }, { 'Idempotency-Key': key() })).body.code, 'INVALID_REQUEST');
  const audits = (await db.query("SELECT action,resource_id,user_id FROM audit_logs WHERE company_id=$1", [A])).rows;
  assert.deepEqual(audits.map(a => [a.action, a.resource_id, a.user_id]), [['business.service.create', k, 'a-owner']], 'one audit receipt for one created service; replays and refusals add none');

  // Admins may write too; Beta's own service.
  for (const name of ['B clean', 'C clean', 'D clean']) assert.equal((await call('POST', '/services', admin, service(name), { 'Idempotency-Key': key() })).status, 200);
  const beta = (await call('POST', '/services', other, service('Beta only'), { 'Idempotency-Key': key() })).body.data;

  // Cursor list: pages of 2 over Alpha's four services, never Beta's.
  const page1 = await call('GET', '/services?limit=2', owner);
  assert.deepEqual(page1.body.data.map(s => s.name), ['B clean', 'C clean']);
  assert.ok(page1.body.nextCursor);
  const page2 = await call('GET', `/services?limit=2&cursor=${page1.body.nextCursor}`, owner);
  assert.deepEqual(page2.body.data.map(s => s.name), ['D clean', 'Regular clean']);
  const page3 = await call('GET', `/services?limit=2&cursor=${page2.body.nextCursor}`, owner);
  assert.deepEqual([page3.body.data, page3.body.nextCursor], [[], null]);
  assert.equal((await call('GET', '/services?cursor=bad', owner)).body.code, 'INVALID_CURSOR');
  assert.deepEqual((await call('GET', '/services', other)).body.data.map(s => s.id), [beta.id]);

  // Two-business isolation by id: Alpha cannot read or replace Beta's service, and Beta's key space is separate.
  assert.equal((await call('GET', `/services/${beta.id}`, owner)).status, 404);
  const crossPut = await call('PUT', `/services/${beta.id}`, owner, { ...service('Taken'), expectedVersion: 1 });
  assert.equal(crossPut.status, 409);
  assert.equal((await call('GET', `/services/${beta.id}`, other)).body.data.name, 'Beta only');
  assert.equal((await call('POST', '/services', other, service('Regular clean'), { 'Idempotency-Key': k })).status, 409, 'Alpha\'s id cannot be claimed by Beta');

  // Versioned replace and archive.
  const replaced = await call('PUT', `/services/${k}`, owner, { ...service('Regular clean', { active: false }), expectedVersion: 1 });
  assert.equal(replaced.body.data.version, 2); assert.equal(replaced.body.data.active, false);
  assert.equal((await call('PUT', `/services/${k}`, owner, { ...service('Regular clean'), expectedVersion: 1 })).body.code, 'VERSION_CONFLICT');
  assert.equal((await call('GET', '/services', owner)).body.data.length, 3, 'archived services are hidden by default');
  assert.equal((await call('GET', '/services?includeInactive=true', owner)).body.data.length, 4);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE company_id=$1 AND action='business.service.replace'", [A])).rows[0].n, 1, 'one receipt for the one successful replace');

  // The contract is served to signed-in callers.
  const doc = await call('GET', '/openapi.json', owner);
  assert.equal(doc.body.openapi, '3.1.0'); assert.ok(doc.body.paths['/api/v1/services/{serviceId}'].put);
} finally { await close(); }
console.log('API_V1_SERVICES_OK');
