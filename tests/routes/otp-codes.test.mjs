/**
 * Tests for server/routes/otp-codes.ts, used by the email verification and password-reset code routes
 * in server/routes/auth-routes.ts (#471 phase 1).
 * Run: node --test --experimental-transform-types tests/routes/otp-codes.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateOtpCode, hashOtpCode, verifyOtpCode, OTP_HASH_PREFIX } from '../../server/routes/otp-codes.ts';

const env = { JWT_SECRET: 'test-secret' };

test('codes are six digits from 100000 to 999999', () => {
  for (let i = 0; i < 2000; i++) {
    const code = generateOtpCode();
    assert.match(code, /^\d{6}$/);
    assert.ok(Number(code) >= 100000 && Number(code) <= 999999);
  }
});

test('codes vary', () => {
  const seen = new Set(Array.from({ length: 200 }, generateOtpCode));
  assert.ok(seen.size > 190, `only ${seen.size} distinct codes in 200`);
});

test('stored value is a keyed hash, never the code itself', () => {
  const stored = hashOtpCode('a@example.com', '123456', env);
  assert.ok(stored.startsWith(OTP_HASH_PREFIX));
  assert.ok(!stored.includes('123456'));
  assert.notEqual(stored, hashOtpCode('a@example.com', '123456', { JWT_SECRET: 'other' }));
});

test('the right code for the right email is accepted, ignoring case and spaces in the email', () => {
  const stored = hashOtpCode('A@Example.com', '654321', env);
  assert.equal(verifyOtpCode({ email: 'a@example.com ', presented: '654321', stored, env }), true);
  assert.equal(verifyOtpCode({ email: 'a@example.com', presented: ' 654321 ', stored, env }), true);
  assert.equal(verifyOtpCode({ email: 'a@example.com', presented: 654321, stored, env }), true);
});

test('wrong code, other email, or junk input is refused', () => {
  const stored = hashOtpCode('a@example.com', '654321', env);
  assert.equal(verifyOtpCode({ email: 'a@example.com', presented: '654320', stored, env }), false);
  assert.equal(verifyOtpCode({ email: 'b@example.com', presented: '654321', stored, env }), false);
  for (const presented of [undefined, null, '', 654320, 1.5, {}, '65432', '6543210', 'abcdef']) {
    assert.equal(verifyOtpCode({ email: 'a@example.com', presented, stored, env }), false);
  }
  assert.equal(verifyOtpCode({ email: 'a@example.com', presented: '654321', stored: '', env }), false);
  assert.equal(verifyOtpCode({ email: 'a@example.com', presented: '654321', stored: null, env }), false);
});

test('a plain code stored before this change still verifies until it expires', () => {
  assert.equal(verifyOtpCode({ email: 'a@example.com', presented: '111222', stored: '111222', env }), true);
  assert.equal(verifyOtpCode({ email: 'a@example.com', presented: '111223', stored: '111222', env }), false);
});

test('a stored reset-token hash never passes as a code', () => {
  const resetHash = 'f'.repeat(64);
  assert.equal(verifyOtpCode({ email: 'a@example.com', presented: '123456', stored: resetHash, env }), false);
});

test('auth routes use the helper: no Math.random codes, no plain insert, no plain compare', () => {
  const src = readFileSync(new URL('../../server/routes/auth-routes.ts', import.meta.url), 'utf8');
  const reset = readFileSync(new URL('../../server/routes/password-reset-request.ts', import.meta.url), 'utf8');
  const combined = src + '\n' + reset;
  const route = (path) => {
    const from = src.indexOf('router.post("' + path + '"');
    assert.ok(from >= 0, path + ' is mounted');
    const to = src.indexOf('router.post(', from + 1);
    return src.slice(from, to === -1 ? undefined : to);
  };
  const signupSend = route('/api/auth/send-otp');
  const signupVerify = route('/api/auth/verify-otp');
  const resetMount = route('/api/auth/forgot-password/send-otp');
  const resetVerify = route('/api/auth/forgot-password/verify-otp');

  assert.doesNotMatch(combined, /Math\.random/, 'Math.random still used by an OTP route or helper');
  assert.doesNotMatch(combined, /otpRecord\.otpCode\s*(?:===|!==|==|!=)|(?:===|!==|==|!=)\s*otpRecord\.otpCode/, 'plain code comparison still present');

  // Both code generators are mounted: signup directly, reset through its extracted handler.
  // Check the actual write boundary, not merely the count of a helper name anywhere in the file.
  assert.match(src, /import \{ generateOtpCode, hashOtpCode, verifyOtpCode \} from ["']\.\/otp-codes(?:\.ts)?["']/);
  assert.match(reset, /import \{ generateOtpCode, hashOtpCode \} from ["']\.\/otp-codes(?:\.ts)?["']/);
  assert.match(src, /import \{ createPasswordResetRequestHandler \} from ["']\.\/password-reset-request(?:\.ts)?["']/);
  assert.match(resetMount, /createPasswordResetRequestHandler\(\{/);
  assert.match(resetMount, /createOtp: \(input\) => credentials\.createOtp\(input\)/);
  assert.match(reset, /export function createPasswordResetRequestHandler\(/);
  assert.match(signupSend, /const otpCode = generateOtpCode\(\)/);
  assert.match(reset, /const otpCode = generateOtpCode\(\)/);
  assert.match(signupSend, /await credentials\.createOtp\(\{\s*email,\s*otpCode: hashOtpCode\(email, otpCode\),/);
  assert.match(reset, /await deps\.createOtp\(\{\s*email,\s*otpCode: hashOtpCode\(email, otpCode\),/);
  assert.equal((combined.match(/otpCode: hashOtpCode\(email, otpCode\)/g) || []).length, 2);
  const writes = [...combined.matchAll(/\.createOtp\(\s*\{([^}]*)\}\s*\)/g)];
  assert.equal(writes.length, 2, 'exactly two OTP write objects');
  assert.equal((combined.match(/\.createOtp\(/g) || []).length, 3, 'only two hashed writes and the mounted reset dependency passthrough');
  for (const [, write] of writes) {
    assert.match(write, /\botpCode\s*:\s*hashOtpCode\(email, otpCode\)\s*,/, 'new OTP must be stored as a keyed hash, not raw or shorthand');
  }

  const verify = /verifyOtpCode\(\{ email, presented: otpCode, stored: otpRecord\.otpCode \}\)/g;
  assert.equal((src.match(verify) || []).length, 2);
  assert.match(signupVerify, new RegExp(verify.source));
  assert.match(resetVerify, new RegExp(verify.source));
});
