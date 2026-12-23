// Synthetic, disposable PostgreSQL + real mounted auth routes, no provider calls.
// Executed with tsx by the parent test so module aliases resolve as in the app.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcrypt';
import pg from 'pg';
import { createScratchDatabase, enabled, readMigration } from './tenancy-migration-chain.mjs';

assert.equal(enabled, true, 'explicit disposable database required');
const scratch = await createScratchDatabase();
const client = new pg.Client({ connectionString: scratch.url });
let server;
let pool;
let authPool;
const originalEnv = { ...process.env };
try {
  process.env.DATABASE_URL = scratch.url;
  process.env.AUTH_DATABASE_URL = '';
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = randomBytes(32).toString('base64');
  delete process.env.TWO_STEP_ADMIN_BREAK_GLASS_UNTIL;
  const originalKey = randomBytes(32).toString('base64');
  process.env.CREDENTIAL_ENCRYPTION_KEY = originalKey;
  await client.connect();
  await client.query('CREATE TABLE users (id varchar PRIMARY KEY, email text NOT NULL)');
  await client.query(readMigration('0042_user_two_step'));
  await client.query('CREATE TABLE user_company_memberships (user_id varchar, company_id uuid, role varchar, created_at timestamptz DEFAULT now())');
  const company = '00000000-0000-4000-8000-000000000099';
  const userRows = ['admin', 'user'].map(role => ({id: `synthetic-${role}`, email: `${role}@example.test`, name: 'Synthetic user', role, credits: 0, planType: 'free', companyId: company, isActive: true}));
  for (const row of userRows) {
    await client.query('INSERT INTO users VALUES ($1,$2)', [row.id, row.email]);
    await client.query('INSERT INTO user_company_memberships (user_id,company_id,role) VALUES ($1,$2,$3)', [row.id, company, 'owner']);
  }
  const dbModule = await import('../../../server/db.ts');
  ({pool, authPool} = dbModule);
  const { createAuthRoutes } = await import('../../../server/routes/auth-routes.ts');
  const { authenticateToken, checkUserActive, requireRole, hashRefreshToken } = await import('../../../server/middleware/auth.ts');
  const { stepAt, totpForStep } = await import('../../../server/routes/two-step.ts');
  const { omitAuthResponseBody } = await import('../../../server/utils/auth-response-log.ts');

  // Credentials are synthetic; bcrypt and actual session creation, challenge store, token signing,
  // tenant membership read, protected /me and HTTP cookies are production code.
  const password = randomBytes(24).toString('hex');
  const passwordHash = await bcrypt.hash(password, 4);
  const issued = [];
  const storage = {
    getUserByEmail: async email => userRows.find(row => row.email === email),
    getUser: async id => userRows.find(row => row.id === id),
    getUserSubscription: async () => undefined,
    getGlobalSetting: async () => undefined,
  };
  const credentials = {
    getPasswordHash: async id => userRows.some(row => row.id === id) ? passwordHash : undefined,
    createRefreshToken: async row => { issued.push(row); },
  };
  const pass = (_req, _res, next) => next();
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  const captured = [];
  // Production logger's exact response-body predicate. Never output a response.
  app.use((req, res, next) => {
    const json = res.json;
    res.json = function(body, ...args) {
      if (!omitAuthResponseBody(req.path)) captured.push(body);
      return json.apply(res, [body, ...args]);
    };
    next();
  });
  app.use(createAuthRoutes({db: dbModule.db, storage, credentials, authenticateToken, requireRole, checkUserActive,
    authRateLimiter: pass, strictRateLimiter: pass, emailService: {}}));
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, body, token) => {
    const res = await fetch(base + path, {method: body === undefined ? 'GET' : 'POST',
      headers: {'content-type': 'application/json', ...(token ? {authorization: `Bearer ${token}`} : {})},
      ...(body === undefined ? {} : {body: JSON.stringify(body)})});
    return {status: res.status, body: await res.json(), cookie: res.headers.get('set-cookie')};
  };
  const login = (role, pass = password) => call('/api/auth/login', {email: `${role}@example.test`, password: pass});
  const confirm = (challengeToken, code) => call('/api/auth/two-step/enrol/finish', {challengeToken, code});
  const verify = (challengeToken, code) => call('/api/auth/two-step/verify', {challengeToken, code});
  const assertSession = async (r, role) => {
    assert.equal(r.status, 200);
    assert.equal(r.body.user.role, role);
    assert.ok(r.body.token);
    assert.match(r.cookie, /HttpOnly/i);
    const rawCookie = r.cookie.split(';')[0].split('=')[1];
    assert.equal(issued.at(-1).token, hashRefreshToken(decodeURIComponent(rawCookie)));
    assert.equal(issued.at(-1).companyId, company);
    const me = await call('/api/auth/me', undefined, r.body.token);
    assert.equal(me.status, 200);
    assert.equal(me.body.role, role);
  };

  assert.equal((await login('admin', 'synthetic-wrong')).status, 401);
  assert.equal((await call('/api/auth/me')).status, 401);
  assert.equal(issued.length, 0);

  for (const value of [undefined, 'ab'.repeat(32)]) {
    if (value === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY;
    else process.env.CREDENTIAL_ENCRYPTION_KEY = value;
    const denied = await login('admin');
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'TWO_STEP_UNAVAILABLE');
    assert.equal(denied.cookie, null);
    assert.equal(denied.body.token, undefined);
    await assertSession(await login('user'), 'user');
  }

  process.env.CREDENTIAL_ENCRYPTION_KEY = originalKey;
  const challenge = await login('admin');
  assert.equal(challenge.status, 200);
  assert.equal(challenge.body.mode, 'enrol');
  assert.equal(challenge.body.token, undefined);
  assert.equal(challenge.cookie, null);
  assert.equal((await call('/api/auth/me', undefined, challenge.body.challengeToken)).status, 403);
  const setup = await call('/api/auth/two-step/enrol/start', {challengeToken: challenge.body.challengeToken});
  assert.equal(setup.status, 200);
  process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  const code = totpForStep(setup.body.secret, stepAt(new Date()));
  const changedPending = await confirm(challenge.body.challengeToken, code);
  assert.equal(changedPending.status, 503);
  assert.equal(changedPending.body.code, 'TWO_STEP_SETUP_UNAVAILABLE');
  assert.equal(changedPending.body.token, undefined);
  process.env.CREDENTIAL_ENCRYPTION_KEY = originalKey;
  const admin = await confirm(challenge.body.challengeToken, code);
  await assertSession(admin, 'admin');
  const backups = admin.body.backupCodes;
  assert.equal(backups.length, 10);

  process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  const enrolled = await login('admin');
  assert.equal(enrolled.body.mode, 'verify');
  const unavailable = await verify(enrolled.body.challengeToken, code);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.body.code, 'TWO_STEP_CODES_UNAVAILABLE');
  assert.equal(unavailable.cookie, null);
  await assertSession(await verify(enrolled.body.challengeToken, backups[0]), 'admin');
  assert.equal((await verify(enrolled.body.challengeToken, backups[0])).status, 401);
  assert.deepEqual(captured, []);
  console.log('ADMIN_AUTH_HTTP_OK');
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  if (pool) await pool.end();
  if (authPool && authPool !== pool) await authPool.end();
  await client.end().catch(() => {});
  await scratch.drop();
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
}
