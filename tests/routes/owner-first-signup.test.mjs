import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { register } from "tsx/esm/api";

register();
process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:1/unused";
const { createAuthRoutes } = await import("../../server/routes/auth-routes.ts");

test("configured owner-first setup denies fresh signup, then normal registration resumes after commit", async (t) => {
  const oldToken = process.env.INSTALL_SETUP_TOKEN;
  t.after(() => { if (oldToken === undefined) delete process.env.INSTALL_SETUP_TOKEN; else process.env.INSTALL_SETUP_TOKEN = oldToken; });
  process.env.INSTALL_SETUP_TOKEN = "synthetic-local-owner-token";
  let installed = false, readFailure = false, dbReads = 0, creates = 0, mails = 0;
  const otps = [];
  const forward = (_req, _res, next) => next();
  const app = express();
  app.use(express.json());
  app.use(createAuthRoutes({
    db: { select: () => ({ from: () => ({ limit: async () => { dbReads++; if (readFailure) throw Error("fixture unreadable"); return installed ? [{ id: "committed-user" }] : []; } }) }) },
    storage: { getUserByEmail: async () => null, getGlobalSetting: async () => null, createUser: async () => { creates++; throw Error("fixture stops after actual signup admission and proof consumption"); } },
    credentials: {
      countOtpsSince: async () => otps.length,
      createOtp: async (row) => { otps.push({ ...row, id: otps.length + 1, attempts: 0 }); },
      latestOtp: async (_email, verified) => otps.filter(row => Boolean(row.verified) === verified).at(-1),
      markOtpVerified: async (id, expectedHash, replacementHash) => { const row = otps[id - 1]; if (row.verified || row.otpCode !== expectedHash) return false; row.verified = true; row.otpCode = replacementHash; return true; },
      consumeSignupProof: async (id, _email, hash) => { const row = otps[id - 1]; if (!row.verified || row.otpCode !== hash || row.consumed) return false; row.consumed = true; return true; },
    },
    authenticateToken: forward, checkUserActive: () => forward, requireRole: () => forward,
    authRateLimiter: forward, strictRateLimiter: forward,
    emailService: { sendOTPEmail: async (_email, code) => { mails++; lastCode = code; return { success: true }; } },
  }));
  let lastCode;
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, "listening");
  const post = (path, body = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/auth/${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "fixture@example.test", ...body }),
  });
  const payload = { name: "New user", password: "local-fixture-password", role: "admin", signupProof: "0".repeat(64) };

  for (const route of ["send-otp", "verify-otp", "register"]) {
    const result = await post(route, payload);
    assert.equal(result.status, 409, route);
  }
  assert.equal(mails, 0); assert.equal(otps.length, 0); assert.equal(creates, 0);
  readFailure = true;
  assert.equal((await post("register", payload)).status, 503);
  assert.equal(creates, 0);
  readFailure = false;

  // A committed existing account permits the same normal signup flow regardless of
  // whether the server still has its setup token (e.g. during key cleanup).
  installed = true;
  assert.equal((await post("send-otp")).status, 200);
  const verified = await post("verify-otp", { otpCode: lastCode });
  assert.equal(verified.status, 200);
  const { signupProof } = await verified.json();
  assert.equal((await post("register", { ...payload, signupProof })).status, 500);
  assert.equal(creates, 1); assert.equal(otps.at(-1).consumed, true);

  // Hosted mode with no explicit owner setup token does not query installation status.
  // No owner-first policy may be inferred from empty users or request-supplied role.
  installed = false;
  delete process.env.INSTALL_SETUP_TOKEN;
  const before = dbReads;
  assert.equal((await post("send-otp")).status, 200);
  assert.equal(dbReads, before);
});
