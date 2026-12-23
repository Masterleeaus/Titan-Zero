// Licence: original TitanZero test code. No Mastra or VoltAgent source is copied.
// Issue #471 phase 4, PR #638: the two-step sign-in flow end to end, as the routes run it.
// server/routes/two-step-flow.ts holds every decision the login, refresh and two-step routes make; the routes
// only send its result. Here it runs with an in-memory store that keeps the real store's rules (single-use,
// expiring challenges with at most 5 tries; single-use backup codes; a TOTP step used once), real AES-GCM
// encryption, and a session issuer that records every session handed out.
// tests/postgres/tenant-postgres-two-step.test.mjs runs the same flow against real PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  passwordLoginStep,
  refreshStep,
  verifyStep,
  enrolStartStep,
  enrolFinishStep,
  statusStep,
  setupStep,
  enableStep,
  regenerateBackupCodesStep,
} from '../../server/routes/two-step-flow.ts';
import { stepAt, totpForStep, CHALLENGE_MAX_ATTEMPTS } from '../../server/routes/two-step.ts';
import { credentialKeyStatus, decryptCredentialValue, encryptCredentialValue } from '../../server/utils/credential-crypto.ts';

const keyEnv = () => ({ CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('base64') });

function memoryStore(clock) {
  const twoStep = new Map(); // userId -> { secretEncrypted, enabled, lastUsedStep }
  const backup = new Map(); // userId -> Map(hash -> used)
  const challenges = new Map(); // id -> { userId, tokenHash, purpose, expiresAt, attempts, used }
  let nextId = 1;
  return {
    twoStep,
    challenges,
    async getTwoStep(_c, userId) {
      const r = twoStep.get(userId);
      return r ? { enabled: r.enabled, secretEncrypted: r.secretEncrypted, lastUsedStep: r.lastUsedStep } : null;
    },
    async startSetup(_c, userId, secretEncrypted) {
      const r = twoStep.get(userId);
      if (r?.enabled) return 'already_enabled';
      twoStep.set(userId, { secretEncrypted, enabled: false, lastUsedStep: null });
      return 'started';
    },
    async confirmSetup(_c, userId, step, hashes) {
      const r = twoStep.get(userId);
      if (!r || r.enabled) return 'not_pending';
      r.enabled = true;
      r.lastUsedStep = step;
      backup.set(userId, new Map(hashes.map((h) => [h, false])));
      return 'enabled';
    },
    async replaceBackupCodes(_c, userId, hashes) {
      if (!twoStep.get(userId)?.enabled) return 'not_enabled';
      backup.set(userId, new Map(hashes.map((h) => [h, false])));
      return 'replaced';
    },
    async recordUsedStep(_c, userId, step) {
      const r = twoStep.get(userId);
      if (!r?.enabled || (r.lastUsedStep !== null && r.lastUsedStep >= step)) return false;
      r.lastUsedStep = step;
      return true;
    },
    async useBackupCode(_c, userId, hash) {
      const codes = backup.get(userId);
      if (!codes || codes.get(hash) !== false) return false;
      codes.set(hash, true);
      return true;
    },
    async remainingBackupCodes(_c, userId) {
      return [...(backup.get(userId)?.values() ?? [])].filter((used) => !used).length;
    },
    async createChallenge(_c, { userId, tokenHash, purpose, expiresAt }) {
      challenges.set(String(nextId++), { userId, tokenHash, purpose, expiresAt, attempts: 0, used: false });
    },
    async takeChallengeAttempt(_c, tokenHash) {
      for (const [id, ch] of challenges) {
        if (ch.tokenHash !== tokenHash) continue;
        if (ch.used || ch.expiresAt <= clock.now || ch.attempts >= CHALLENGE_MAX_ATTEMPTS) return null;
        ch.attempts += 1;
        return { id, userId: ch.userId, purpose: ch.purpose };
      }
      return null;
    },
    async finishChallenge(_c, id) {
      const ch = challenges.get(id);
      if (!ch || ch.used) return false;
      ch.used = true;
      return true;
    },
  };
}

function setup({ configured = true, breakGlass = false } = {}) {
  const clock = { now: new Date('2026-12-14T00:00:00Z') };
  const env = keyEnv();
  const users = new Map([
    ['admin-1', { id: 'admin-1', email: 'admin@example.test', role: 'admin', isActive: true }],
    ['user-1', { id: 'user-1', email: 'user@example.test', role: 'user', isActive: true }],
  ]);
  const sessions = [];
  const audits = [];
  const logs = [];
  const store = memoryStore(clock);
  const state = { configured, breakGlass, env };
  const deps = {
    store,
    withClient: (work) => work({ query: async () => { throw new Error('the in-memory store takes no SQL'); } }),
    getUser: async (id) => users.get(id),
    issueSession: async (user) => {
      sessions.push(user.id);
      return { user: { id: user.id }, token: `access-${sessions.length}` };
    },
    audit: (event) => audits.push(event),
    log: (level, message) => logs.push({ level, message }),
    configured: () => state.configured,
    breakGlass: () => state.breakGlass,
    encrypt: (plain) => encryptCredentialValue(plain, state.env),
    decrypt: (stored) => decryptCredentialValue(stored, state.env),
    now: () => clock.now,
  };
  const codeFor = (secret, offsetSteps = 0) => totpForStep(secret, stepAt(clock.now) + offsetSteps);
  const tick = (seconds) => { clock.now = new Date(clock.now.getTime() + seconds * 1000); };
  return { deps, users, sessions, audits, logs, store, state, codeFor, tick };
}

/** Signs an admin in for the first time and enrols them; returns the secret and the backup codes. */
async function enrolAdmin(t) {
  const login = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  const start = await enrolStartStep(t.deps, { challengeToken: login.body.challengeToken });
  const finish = await enrolFinishStep(t.deps, { challengeToken: login.body.challengeToken, code: t.codeFor(start.body.secret) });
  assert.equal(finish.status, 200);
  return { secret: start.body.secret, backupCodes: finish.body.backupCodes };
}

test('an ordinary user without two-step gets a session straight away and is never asked to enrol', async () => {
  for (const configured of [true, false]) {
    const t = setup({ configured });
    const result = await passwordLoginStep(t.deps, t.users.get('user-1'));
    assert.equal(result.status, 200);
    assert.equal(result.body.twoStepRequired, undefined);
    assert.deepEqual(t.sessions, ['user-1']);
    assert.equal(t.store.challenges.size, 0);
    assert.equal(await refreshStep(t.deps, t.users.get('user-1')), true);
  }
});

test('a platform admin gets no session until enrolment is finished', async () => {
  const t = setup();
  const login = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  assert.equal(login.status, 200);
  assert.equal(login.body.twoStepRequired, true);
  assert.equal(login.body.mode, 'enrol');
  assert.equal(login.body.token, undefined, 'no access token in the challenge');
  assert.deepEqual(t.sessions, []);

  // The enrol challenge is not a verify challenge.
  assert.equal((await verifyStep(t.deps, { challengeToken: login.body.challengeToken, code: '123456' })).status, 401);
  assert.deepEqual(t.sessions, []);

  const start = await enrolStartStep(t.deps, { challengeToken: login.body.challengeToken });
  assert.equal(start.status, 200);
  assert.match(start.body.otpauthUrl, /^otpauth:\/\/totp\//);
  assert.deepEqual(t.sessions, [], 'starting enrolment hands out no session');
  assert.notEqual(t.store.twoStep.get('admin-1').secretEncrypted, start.body.secret, 'the secret is stored encrypted');

  const wrong = await enrolFinishStep(t.deps, { challengeToken: login.body.challengeToken, code: '000000' });
  assert.equal(wrong.status, 401);
  assert.deepEqual(t.sessions, []);

  const finish = await enrolFinishStep(t.deps, { challengeToken: login.body.challengeToken, code: t.codeFor(start.body.secret) });
  assert.equal(finish.status, 200);
  assert.deepEqual(t.sessions, ['admin-1']);
  assert.equal(finish.body.backupCodes.length, 10);
  assert.ok(t.audits.some((a) => a.action === 'user.two_step_on' && a.userId === 'admin-1'));
  assert.equal(await refreshStep(t.deps, t.users.get('admin-1')), true);
});

test('an admin without two-step cannot refresh into a new access token', async () => {
  const t = setup();
  assert.equal(await refreshStep(t.deps, t.users.get('admin-1')), false);
  // A user made admin after signing in is treated the same way.
  t.users.get('user-1').role = 'admin';
  assert.equal(await refreshStep(t.deps, t.users.get('user-1')), false);
});

test('without the encryption key, admin sign-in fails closed; break-glass lets one in and is audited', async () => {
  const t = setup({ configured: false });
  const closed = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  assert.equal(closed.status, 403);
  assert.equal(closed.body.code, 'TWO_STEP_UNAVAILABLE');
  assert.deepEqual(t.sessions, []);
  assert.ok(t.audits.some((a) => a.action === 'user.two_step_admin_closed'));
  assert.ok(t.logs.some((l) => l.level === 'error'));
  assert.equal(await refreshStep(t.deps, t.users.get('admin-1')), false);

  t.state.breakGlass = true;
  const glass = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  assert.equal(glass.status, 200);
  assert.deepEqual(t.sessions, ['admin-1']);
  assert.ok(t.audits.some((a) => a.action === 'user.two_step_break_glass' && a.userId === 'admin-1'));
  assert.equal(await refreshStep(t.deps, t.users.get('admin-1')), true);

  // Enrolment cannot start without the key.
  t.state.breakGlass = false;
  assert.equal((await setupStep(t.deps, t.users.get('admin-1'))).status, 503);
});

test('a challenge token works once: a replay after success gets no second session', async () => {
  const t = setup();
  const { secret } = await enrolAdmin(t);
  t.tick(60);
  const login = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  assert.equal(login.body.mode, 'verify');
  const ok = await verifyStep(t.deps, { challengeToken: login.body.challengeToken, code: t.codeFor(secret) });
  assert.equal(ok.status, 200);
  assert.deepEqual(t.sessions, ['admin-1', 'admin-1']);

  t.tick(30);
  const replay = await verifyStep(t.deps, { challengeToken: login.body.challengeToken, code: t.codeFor(secret) });
  assert.equal(replay.status, 401);
  assert.equal(replay.body.code, 'TWO_STEP_CHALLENGE_INVALID');
  assert.equal(t.sessions.length, 2);
});

test('the same authenticator code cannot be used twice, even with a fresh challenge', async () => {
  const t = setup();
  const { secret } = await enrolAdmin(t);
  t.tick(60);
  const code = t.codeFor(secret);
  const first = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  assert.equal((await verifyStep(t.deps, { challengeToken: first.body.challengeToken, code })).status, 200);
  const second = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  const again = await verifyStep(t.deps, { challengeToken: second.body.challengeToken, code });
  assert.equal(again.status, 401);
  assert.equal(again.body.code, 'TWO_STEP_BAD_CODE');
});

test('five wrong codes end a challenge; an expired challenge is refused', async () => {
  const t = setup();
  const { secret } = await enrolAdmin(t);
  t.tick(60);
  const login = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  for (let i = 0; i < CHALLENGE_MAX_ATTEMPTS; i += 1) {
    assert.equal((await verifyStep(t.deps, { challengeToken: login.body.challengeToken, code: '000000' })).body.code, 'TWO_STEP_BAD_CODE');
  }
  const locked = await verifyStep(t.deps, { challengeToken: login.body.challengeToken, code: t.codeFor(secret) });
  assert.equal(locked.body.code, 'TWO_STEP_CHALLENGE_INVALID');

  const late = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  t.tick(5 * 60 + 1);
  assert.equal((await verifyStep(t.deps, { challengeToken: late.body.challengeToken, code: t.codeFor(secret) })).body.code, 'TWO_STEP_CHALLENGE_INVALID');
  assert.equal(t.sessions.length, 1, 'only the enrolment session');
});

test('a user suspended or removed after the password step cannot finish signing in', async () => {
  const t = setup();
  const { secret } = await enrolAdmin(t);
  t.tick(60);
  const login = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  t.users.get('admin-1').isActive = false;
  const suspended = await verifyStep(t.deps, { challengeToken: login.body.challengeToken, code: t.codeFor(secret) });
  assert.equal(suspended.status, 403);
  assert.equal(suspended.body.code, 'ACCOUNT_SUSPENDED');
  assert.equal(t.sessions.length, 1);

  // A suspended admin cannot start enrolment either.
  const fresh = setup();
  const enrolLogin = await passwordLoginStep(fresh.deps, fresh.users.get('admin-1'));
  fresh.users.get('admin-1').isActive = false;
  assert.equal((await enrolStartStep(fresh.deps, { challengeToken: enrolLogin.body.challengeToken })).status, 401);

  t.users.get('admin-1').isActive = true;
  t.tick(60);
  const again = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  t.users.delete('admin-1');
  assert.equal((await verifyStep(t.deps, { challengeToken: again.body.challengeToken, code: t.codeFor(secret) })).status, 401);
  assert.equal(t.sessions.length, 1);
});

test('backup codes are shown once, then only counted; each works once; new ones replace the old', async () => {
  const t = setup();
  const { secret, backupCodes } = await enrolAdmin(t);
  const status = await statusStep(t.deps, { id: 'admin-1', role: 'admin' });
  assert.deepEqual(status.body, { enabled: true, required: true, available: true, backupCodesLeft: 10 });
  assert.ok(!JSON.stringify(status.body).includes(backupCodes[0]), 'status never contains a code');

  const login = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  const used = await verifyStep(t.deps, { challengeToken: login.body.challengeToken, code: backupCodes[0] });
  assert.equal(used.status, 200);
  assert.equal(used.body.backupCodesLeft, 9);
  assert.equal(used.body.backupCodes, undefined, 'signing in with a code does not show the codes again');
  assert.ok(t.audits.some((a) => a.action === 'user.two_step_backup_code_used'));

  const second = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  assert.equal((await verifyStep(t.deps, { challengeToken: second.body.challengeToken, code: backupCodes[0] })).body.code, 'TWO_STEP_BAD_CODE');

  t.tick(60);
  const fresh = await regenerateBackupCodesStep(t.deps, 'admin-1', t.codeFor(secret));
  assert.equal(fresh.status, 200);
  assert.equal(fresh.body.backupCodes.length, 10);
  const third = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  assert.equal((await verifyStep(t.deps, { challengeToken: third.body.challengeToken, code: backupCodes[1] })).body.code, 'TWO_STEP_BAD_CODE', 'old codes stop working');
  const fourth = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  assert.equal((await verifyStep(t.deps, { challengeToken: fourth.body.challengeToken, code: fresh.body.backupCodes[0] })).status, 200);
});

test('key missing or changed: authenticator codes are refused clearly, backup codes still sign in', async () => {
  const t = setup();
  const { secret, backupCodes } = await enrolAdmin(t);
  t.tick(60);

  // Rotated key: the stored secret can no longer be decrypted.
  t.state.env = keyEnv();
  const login = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  assert.equal(login.body.mode, 'verify', 'an admin with two-step on is still asked for a code, not locked out');
  const totp = await verifyStep(t.deps, { challengeToken: login.body.challengeToken, code: t.codeFor(secret) });
  assert.equal(totp.status, 503);
  assert.equal(totp.body.code, 'TWO_STEP_CODES_UNAVAILABLE');
  assert.ok(t.logs.some((l) => l.level === 'error' && /cannot be decrypted/.test(l.message)));
  const backup = await verifyStep(t.deps, { challengeToken: login.body.challengeToken, code: backupCodes[0] });
  assert.equal(backup.status, 200);

  // Missing key: same outcome, and refresh still works for an admin who has two-step on.
  t.state.configured = false;
  t.state.env = {};
  const again = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  assert.equal(again.body.mode, 'verify');
  assert.equal((await verifyStep(t.deps, { challengeToken: again.body.challengeToken, code: t.codeFor(secret) })).status, 503);
  assert.equal((await verifyStep(t.deps, { challengeToken: again.body.challengeToken, code: backupCodes[1] })).status, 200);
  assert.equal(await refreshStep(t.deps, t.users.get('admin-1')), true);
});

test('settings: an ordinary user can turn two-step on; the codes come back in that one response', async () => {
  const t = setup();
  const user = t.users.get('user-1');
  const started = await setupStep(t.deps, user);
  assert.equal(started.status, 200);
  assert.equal((await enableStep(t.deps, 'user-1', '000000')).status, 400);
  const enabled = await enableStep(t.deps, 'user-1', t.codeFor(started.body.secret));
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.backupCodes.length, 10);
  assert.equal((await setupStep(t.deps, user)).status, 409, 'cannot restart setup while on');
  assert.deepEqual((await statusStep(t.deps, { id: 'user-1', role: 'user' })).body, { enabled: true, required: false, available: true, backupCodesLeft: 10 });
  const login = await passwordLoginStep(t.deps, user);
  assert.equal(login.body.mode, 'verify', 'once on, the user is asked for a code too');
});

test('actual malformed and missing encryption keys fail closed with safe operator diagnosis', async () => {
  for (const [env, expected] of [[{}, 'missing'], [{ CREDENTIAL_ENCRYPTION_KEY: 'ab'.repeat(32) }, 'malformed']]) {
    const t = setup();
    t.state.env = env;
    t.deps.keyStatus = () => credentialKeyStatus(t.state.env);
    t.deps.configured = () => t.deps.keyStatus() === 'valid';
    const refused = await passwordLoginStep(t.deps, t.users.get('admin-1'));
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'TWO_STEP_UNAVAILABLE');
    assert.equal(t.audits.at(-1).metadata.reason, `encryption_key_${expected}`);
    assert.ok(t.logs.at(-1).message.includes(expected));
    assert.ok(!t.logs.at(-1).message.includes('ab'.repeat(32)));
    assert.deepEqual(t.sessions, []);
    assert.equal((await passwordLoginStep(t.deps, t.users.get('user-1'))).status, 200);
    assert.deepEqual(t.sessions, ['user-1']);
  }
});

test('changed but valid key during pending admin enrolment returns safe 503 without issuing session', async () => {
  const t = setup();
  const login = await passwordLoginStep(t.deps, t.users.get('admin-1'));
  const start = await enrolStartStep(t.deps, { challengeToken: login.body.challengeToken });
  const oldKey = t.state.env;
  t.state.env = keyEnv();
  const refusal = await enrolFinishStep(t.deps, { challengeToken: login.body.challengeToken, code: t.codeFor(start.body.secret) });
  assert.equal(refusal.status, 503);
  assert.equal(refusal.body.code, 'TWO_STEP_SETUP_UNAVAILABLE');
  assert.ok(!JSON.stringify(refusal).includes(start.body.secret));
  assert.deepEqual(t.sessions, []);
  assert.equal(t.store.twoStep.get('admin-1').enabled, false);
  t.state.env = oldKey;
  const recovered = await enrolFinishStep(t.deps, { challengeToken: login.body.challengeToken, code: t.codeFor(start.body.secret) });
  assert.equal(recovered.status, 200);
  assert.deepEqual(t.sessions, ['admin-1']);
});

test('changed but valid key during ordinary settings setup does not enable MFA', async () => {
  const t = setup();
  const user = t.users.get('user-1');
  const pending = await setupStep(t.deps, user);
  const oldKey = t.state.env;
  t.state.env = keyEnv();
  const refusal = await enableStep(t.deps, user.id, t.codeFor(pending.body.secret));
  assert.equal(refusal.status, 503);
  assert.equal(refusal.body.code, 'TWO_STEP_SETUP_UNAVAILABLE');
  assert.equal(t.store.twoStep.get(user.id).enabled, false);
  t.state.env = oldKey;
  assert.equal((await enableStep(t.deps, user.id, t.codeFor(pending.body.secret))).status, 200);
});
