// Internal API v1 (#1407) mounted scenario; run by tenant-postgres-api-v1-services.test.mjs through tsx.
// Real JWT sign-in, roles, two-business isolation, cursor lists, Idempotency-Key replay and the OpenAPI route.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import express from 'express';
import pg from 'pg';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './tenancy-migration-chain.mjs';

assert.ok(enabled, 'Disposable PostgreSQL opt-in required');
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const service = (name, extra = {}) => ({ name, pricingMode: 'fixed', rateCents: 8500, currency: 'AUD', durationMinutes: 60, ...extra });
const scratch = await createScratchDatabase(), db = new pg.Client({ connectionString: scratch.url });
let server, pool, authPool;
try {
  await db.connect();
  await ensureRestrictedRole(db);
  await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
    CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,
    action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
  for (const m of ['0010c_chatbot', '0014_workforce_tool_tables', '0017_user_company_memberships', '0030_tzfd_site_connections', '0041_company_invitations', '0044_clients_properties', '0046_business_services', '0047_quote_job_foundation', '0048_service_invoices', '0079_service_invoice_payment_evidence', '0049_job_visits', '0050_business_api_authority'])
    await db.query(readMigration(m));
  await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')", [A, B]);
  await db.query("INSERT INTO users(id) VALUES('a-owner'),('b-owner'),('a-admin'),('a-member')");
  await db.query(`INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('a-owner',$1,'owner'),('b-owner',$2,'owner'),('a-admin',$1,'admin'),('a-member',$1,'member')`, [A, B]);

  process.env.DATABASE_URL = scratch.url;
  delete process.env.AUTH_DATABASE_URL; delete process.env.AUTH_SECRETS_ISOLATED;
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  process.env.DESK_APP_DB_ROLE = 'desk_app';
  const database = await import('../../../server/db.ts');
  pool = database.pool; authPool = database.authPool;
  const { generateShortAccessToken } = await import('../../../server/middleware/auth.ts');
  const { registerApiV1 } = await import('../../../server/api/v1/index.ts');
  const { createV1RateLimit } = await import('../../../server/api/v1/rate-limit.ts');
  const app = express(); app.use(express.json());
  registerApiV1(app, { rateLimit: createV1RateLimit({ perMinute: 1000 }) });
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const token = (user, company) => generateShortAccessToken(user, 'admin', company);
  const owner = token('a-owner', A), admin = token('a-admin', A), member = token('a-member', A), other = token('b-owner', B);
  const call = async (method, path, auth, body, headers = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(auth ? { authorization: 'Bearer ' + auth } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const key = () => crypto.randomUUID();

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
} finally {
  if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
  await pool?.end().catch(() => {}); await authPool?.end?.().catch(() => {});
  await db.end().catch(() => {}); await scratch.drop();
}
console.log('API_V1_SERVICES_OK');
