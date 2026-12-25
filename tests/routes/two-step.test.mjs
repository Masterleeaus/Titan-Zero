// Licence: original TitanZero test code. No Mastra or VoltAgent source is copied.
// Issue #471 phase 4: optional two-step login. Rules, route wiring and migration text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  base32Decode, base32Encode, generateTotpSecret, totpForStep, stepAt, verifyTotp, normaliseTotpCode,
  otpauthUri, generateBackupCodes, normaliseBackupCode, hashBackupCode, issueChallengeToken, hashChallengeToken,
  looksLikeChallengeToken, challengeExpiry, twoStepRequirement, disableRefusal, refreshAllowed, breakGlassActive,
  CHALLENGE_TTL_SECONDS, CHALLENGE_MAX_ATTEMPTS, BACKUP_CODE_COUNT,
} from '../../server/routes/two-step.ts';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
// RFC 6238 appendix B, SHA-1 key "12345678901234567890". The RFC lists 8 digits; these are the last 6.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));
const at = (seconds) => new Date(seconds * 1000);

test('base32 round-trips and matches the RFC key encoding', () => {
  assert.equal(RFC_SECRET, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(base32Decode(RFC_SECRET).toString(), '12345678901234567890');
  assert.equal(base32Decode('gezd gnbv-gy3tqojq').toString(), '1234567890');
  assert.throws(() => base32Decode('NOT-BASE32-1!'));
  const secret = generateTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.equal(base32Decode(secret).length, 20);
});

test('codes match the RFC 6238 test vectors', () => {
  for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037']]) {
    assert.equal(totpForStep(RFC_SECRET, stepAt(at(seconds))), code, `t=${seconds}`);
  }
});

test('a code is accepted for one step either side, and never replayed', () => {
  const now = at(1234567890);
  const step = stepAt(now);
  assert.equal(verifyTotp({ secret: RFC_SECRET, code: '005924', now }), step);
  assert.equal(verifyTotp({ secret: RFC_SECRET, code: totpForStep(RFC_SECRET, step - 1), now }), step - 1);
  assert.equal(verifyTotp({ secret: RFC_SECRET, code: totpForStep(RFC_SECRET, step + 1), now }), step + 1);
  assert.equal(verifyTotp({ secret: RFC_SECRET, code: totpForStep(RFC_SECRET, step - 2), now }), null);
  assert.equal(verifyTotp({ secret: RFC_SECRET, code: '005924', now, lastUsedStep: step }), null, 'same step again');
  assert.equal(verifyTotp({ secret: RFC_SECRET, code: totpForStep(RFC_SECRET, step - 1), now, lastUsedStep: step }), null, 'older step');
  assert.equal(verifyTotp({ secret: RFC_SECRET, code: ' 005 924 ', now }), step);
  for (const bad of ['00592', '0059245', 'abcdef', 5924, undefined, null]) assert.equal(normaliseTotpCode(bad), null);
});

test('the authenticator link names the app and the account', () => {
  const uri = otpauthUri('jo@example.test', 'ABCDEF');
  assert.match(uri, /^otpauth:\/\/totp\/Titan%20Zero%3Ajo%40example\.test\?/);
  assert.match(uri, /secret=ABCDEF/);
  assert.match(uri, /issuer=Titan\+Zero/);
  assert.match(uri, /digits=6/);
  assert.match(uri, /period=30/);
});

test('backup codes: ten unique codes, shown once, only hashes kept', () => {
  const { codes, hashes } = generateBackupCodes();
  assert.equal(codes.length, BACKUP_CODE_COUNT);
  assert.equal(new Set(codes).size, BACKUP_CODE_COUNT);
  for (const code of codes) assert.match(code, /^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/);
  assert.deepEqual(hashes, codes.map((c) => hashBackupCode(normaliseBackupCode(c))));
  for (let i = 0; i < codes.length; i++) assert.ok(!hashes[i].includes(codes[i].replace('-', '')));
  assert.equal(normaliseBackupCode(codes[0].toLowerCase()), codes[0].replace('-', ''));
  assert.equal(normaliseBackupCode('ABCDE-FGHI0'), null, 'zero is not in the alphabet');
  assert.equal(normaliseBackupCode('123456'), null);
});

test('challenge tokens: random, stored hashed, five minutes, five tries', () => {
  const a = issueChallengeToken();
  const b = issueChallengeToken();
  assert.notEqual(a.token, b.token);
  assert.ok(looksLikeChallengeToken(a.token));
  assert.equal(a.hash, hashChallengeToken(a.token));
  assert.notEqual(a.hash, a.token);
  assert.equal(looksLikeChallengeToken('x'.repeat(64)), false);
  assert.equal(challengeExpiry(at(1000)).getTime(), (1000 + CHALLENGE_TTL_SECONDS) * 1000);
  assert.equal(CHALLENGE_TTL_SECONDS, 300);
  assert.equal(CHALLENGE_MAX_ATTEMPTS, 5);
});

test('optional for everyone, required for platform admins, and closed for admins when the key is missing', () => {
  assert.equal(twoStepRequirement({ platformRole: 'user', enabled: false, configured: true }), 'none');
  assert.equal(twoStepRequirement({ platformRole: 'user', enabled: true, configured: true }), 'verify');
  assert.equal(twoStepRequirement({ platformRole: 'admin', enabled: true, configured: true }), 'verify');
  assert.equal(twoStepRequirement({ platformRole: 'admin', enabled: false, configured: true }), 'enrol');
  assert.equal(twoStepRequirement({ platformRole: 'admin', enabled: false, configured: false }), 'closed', 'no key: admin sign-in fails closed');
  assert.equal(twoStepRequirement({ platformRole: 'admin', enabled: false, configured: false, breakGlass: true }), 'break_glass');
  assert.equal(twoStepRequirement({ platformRole: 'admin', enabled: false, configured: true, breakGlass: true }), 'enrol', 'break-glass only matters without the key');
  assert.equal(twoStepRequirement({ platformRole: 'user', enabled: false, configured: false }), 'none', 'ordinary users are never forced');
  assert.equal(refreshAllowed({ platformRole: 'user', enabled: false, configured: true }), true);
  assert.equal(refreshAllowed({ platformRole: 'admin', enabled: true, configured: false }), true);
  assert.equal(refreshAllowed({ platformRole: 'admin', enabled: false, configured: true }), false);
  assert.equal(refreshAllowed({ platformRole: 'admin', enabled: false, configured: false }), false);
  assert.equal(refreshAllowed({ platformRole: 'admin', enabled: false, configured: false, breakGlass: true }), true);
  assert.equal(refreshAllowed({ platformRole: 'admin', enabled: false, configured: true, breakGlass: true }), false);
  assert.ok(disableRefusal('admin'));
  assert.equal(disableRefusal('user'), null);
});

test('break-glass: only a valid time in the next 24 hours counts', () => {
  const now = new Date('2026-12-14T00:00:00Z');
  assert.equal(breakGlassActive(undefined, now), false);
  assert.equal(breakGlassActive('', now), false);
  assert.equal(breakGlassActive('true', now), false, 'a plain switch is not accepted');
  assert.equal(breakGlassActive('2026-12-13T23:00:00Z', now), false, 'past');
  assert.equal(breakGlassActive('2026-12-14T06:00:00Z', now), true);
  assert.equal(breakGlassActive('2026-12-15T00:00:00Z', now), true, 'exactly 24 hours');
  assert.equal(breakGlassActive('2026-12-16T00:00:00Z', now), false, 'more than 24 hours ahead is ignored');
});

test('login and refresh both go through the two-step flow', () => {
  const routes = read('server/routes/auth-routes.ts');
  const login = routes.slice(routes.indexOf('router.post("/api/auth/login"'), routes.indexOf('router.post("/api/auth/refresh"'));
  const gateAt = login.indexOf('return finishPasswordLogin(ctx, req, res, user);');
  assert.ok(gateAt > 0, 'login sends whatever the two-step flow decides');
  assert.ok(login.indexOf('if (user.isActive === false)') < gateAt, 'suspended accounts are refused first');
  assert.ok(!/issueLoginSession|createRefreshTokenData|generateShortAccessToken/.test(login), 'login has no other way to issue a session');
  const refresh = routes.slice(routes.indexOf('router.post("/api/auth/refresh"'), routes.indexOf('router.post("/api/auth/logout"'));
  const refreshGate = refresh.indexOf('twoStepAllowsRefresh(ctx, req, res, user)');
  assert.ok(refreshGate > 0 && refreshGate < refresh.indexOf('generateShortAccessToken('), 'refresh checks two-step before minting a token');
  assert.match(refresh, /code: "TWO_STEP_REQUIRED"/);
  assert.match(routes, /registerTwoStepRoutes\(router, ctx\);/);
});

test('two-step routes: pre-sign-in routes take a challenge, settings routes need a signed-in user', () => {
  const src = read('server/routes/two-step-routes.ts');
  const routes = [...src.matchAll(/router\.(get|post)\("([^"]+)",\s*([^,]+),/g)].map((m) => ({ path: `${m[1]} ${m[2]}`, first: m[3].trim() }));
  const pre = ['post /api/auth/two-step/verify', 'post /api/auth/two-step/enrol/start', 'post /api/auth/two-step/enrol/finish'];
  for (const r of routes) {
    if (pre.includes(r.path)) assert.equal(r.first, 'strictRateLimiter', r.path);
    else assert.equal(r.first, 'authenticateToken', r.path);
  }
  assert.deepEqual(routes.map((r) => r.path).sort(), [
    'get /api/auth/two-step', 'post /api/auth/two-step/backup-codes', 'post /api/auth/two-step/disable',
    'post /api/auth/two-step/enable', 'post /api/auth/two-step/setup', ...pre,
  ].sort());
  // Every pre-sign-in step spends a try before it checks anything else.
  const flow = read('server/routes/two-step-flow.ts');
  for (const fn of ['verifyStep', 'enrolStartStep', 'enrolFinishStep']) {
    const body = flow.slice(flow.indexOf(`export async function ${fn}(`));
    const end = body.indexOf('\nexport ', 10);
    const take = body.indexOf('store.takeChallengeAttempt(client, hashChallengeToken(token))');
    assert.ok(take > 0 && take < end, fn);
  }
  assert.match(src, /verifyStep\(deps, \{ challengeToken: req\.body\?\.challengeToken, code: req\.body\?\.code \}\)/);
  assert.match(src, /const refusal = disableRefusal\(req\.userRole\);/);
  assert.match(src, /const passwordHash = await ctx\.credentials\.getPasswordHash\(user\.id\);/);
  assert.match(src, /bcrypt\.compare\(password, passwordHash\)/);
  assert.match(src, /encrypt: \(plain\) => encryptCredentialValue\(plain\)/);
  assert.match(flow, /store\.startSetup\(client, user\.id, deps\.encrypt\(secret\)\)/);
  assert.ok(!/secret_encrypted[^\n]*\$\{secret\}/.test(src), 'the secret is never stored in plain text');
  const allow = JSON.parse(read('tests/security/route-auth-allowlist.json'));
  const listed = JSON.stringify(allow);
  for (const path of pre) assert.ok(listed.includes(`"path":"${path.slice(5)}"`), `${path} is in the reviewed allowlist`);
});

test('migration 0042: secret encrypted, codes hashed, challenges single use; journalled after the company registry', () => {
  const sql = read('migrations/0042_user_two_step.sql');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS user_two_step \(/);
  assert.match(sql, /secret_encrypted\s+text NOT NULL/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS user_two_step_backup_codes \(/);
  assert.match(sql, /code_hash\s+text NOT NULL/);
  assert.match(sql, /token_hash\s+text NOT NULL UNIQUE/);
  assert.match(sql, /CHECK \(purpose IN \('verify', 'enrol'\)\)/);
  assert.ok(!/ALTER TABLE users/.test(sql), 'no change to existing tables');
  const down = read('migrations/0042_user_two_step.down.sql');
  for (const table of ['two_step_challenges', 'user_two_step_backup_codes', 'user_two_step']) assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${table};`));
  assert.match(read('scripts/run-safe-migration.mjs'), /\{ file: '0042_user_two_step\.sql', required: true \}/);
  const journal = JSON.parse(read('migrations/meta/_journal.json'));
  const entry = journal.entries.find((e) => e.tag === '0042_user_two_step');
  const registry = journal.entries.find((e) => e.tag === '0041a_company_registry');
  assert.ok(entry && registry && entry.idx > registry.idx, 'two-step runs after the company registry');
  journal.entries.forEach((e, i) => assert.equal(e.idx, i));
});

test('client: every login form hands off to /two-step, and settings show the two-step card', () => {
  for (const file of ['client/src/pages/LoginPage.tsx', 'client/src/pages/Login.tsx', 'client/src/components/landing/AuthDialog.tsx']) {
    const src = read(file);
    const handoff = src.indexOf('if (isTwoStepChallenge(');
    assert.ok(handoff > 0, file);
    const persistence = src.indexOf(file.endsWith('/LoginPage.tsx') ? 'persistPasswordSession(' : 'AuthStorage.setAuthData(');
    assert.ok(persistence > handoff, `${file}: no session is stored before the code is checked`);
  }
  const lib = read('client/src/lib/two-step.ts');
  assert.match(lib, /sessionStorage\.setItem\(\s*TWO_STEP_KEY/);
  assert.match(lib, /window\.location\.href = continueFrontDeskIntent\("\/two-step", window\.location\.search\);/);
  assert.ok(!/two-step\?|challengeToken=/.test(lib), 'the challenge never goes in the address bar');
  assert.match(read('client/src/App.tsx'), /<Route path="\/two-step" component=\{TwoStepSignIn\} \/>/);
  const settings = read('client/src/pages/Settings.tsx');
  assert.match(settings, /<TwoStepSettings \/>/);
  const page = read('client/src/pages/TwoStepSignIn.tsx');
  for (const path of ['/api/auth/two-step/verify', '/api/auth/two-step/enrol/start', '/api/auth/two-step/enrol/finish']) assert.ok(page.includes(path), path);
});
