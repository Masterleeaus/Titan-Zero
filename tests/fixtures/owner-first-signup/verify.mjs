// Run only with a disposable, fully migrated PostgreSQL database named owner_first_fixture.
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { register } from "tsx/esm/api";
if (process.env.OWNER_FIRST_TEST_DISPOSABLE !== "true") throw Error("requires an explicitly disposable database");
const url = new URL(process.env.DATABASE_URL);
if (!["127.0.0.1", "localhost"].includes(url.hostname) || url.pathname !== "/owner_first_fixture") throw Error("requires local owner_first_fixture");
register();
const { db, pool, authPool } = await import("../../../server/db.ts");
const { storage } = await import("../../../server/storage.ts");
const { createCredentialStore } = await import("../../../server/auth/credential-store.ts");
const { createAuthRoutes } = await import("../../../server/routes/auth-routes.ts");
const { createPublicRoutes } = await import("../../../server/routes/public-routes.ts");
const count = async () => Number((await pool.query("select count(*) n from users")).rows[0].n);
assert.equal(await count(), 0);
let delivered, emails = 0;
const forward = (_req, _res, next) => next();
const ctx = {
  db, storage, credentials: createCredentialStore(authPool),
  authenticateToken: forward, requireRole: () => forward, checkUserActive: () => forward,
  authRateLimiter: forward, strictRateLimiter: forward,
  emailService: {
    sendOTPEmail: async (_email, code) => { emails++; delivered = code; return { success: true }; },
    sendWelcomeEmail: async () => ({ success: true }),
  },
};
const app = express(); app.use(express.json()); app.use(createAuthRoutes(ctx)); app.use(createPublicRoutes(ctx));
const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port;
const email = "local-signup@example.invalid";
const token = "synthetic-owner-first-fixture-token";
const post = (path, body = {}, headers = {}) => fetch(base + path, {
  method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ email, ...body }),
});
try {
  delete process.env.INSTALL_SETUP_TOKEN;
  assert.equal((await post("/api/auth/send-otp")).status, 200);
  const verified = await post("/api/auth/verify-otp", { otpCode: delivered });
  assert.equal(verified.status, 200);
  const { signupProof } = await verified.json();
  const signup = { name: "Local Signup", password: "fixture-local-password", signupProof, role: "admin" };
  process.env.INSTALL_SETUP_TOKEN = token;
  assert.equal((await post("/api/auth/send-otp")).status, 409);
  assert.equal((await post("/api/auth/verify-otp", { otpCode: delivered })).status, 409);
  assert.equal((await post("/api/auth/register", signup)).status, 409);
  assert.equal(await count(), 0); assert.equal(emails, 1);
  console.log("PASS real PostgreSQL valid stale signup proof and public OTP cannot preempt owner");
  const writer = await pool.connect();
  try {
    await writer.query("BEGIN");
    await writer.query("select pg_advisory_xact_lock(21450901,1)");
    await writer.query("insert into users(email,password,name,role) values('uncommitted@example.invalid','fixture','Uncommitted','admin')");
    assert.equal((await post("/api/auth/register", signup)).status, 409);
    assert.equal(await count(), 0);
    await writer.query("ROLLBACK");
  } finally { writer.release(); }
  console.log("PASS independent live registration cannot see in-flight owner transaction as installed");
  assert.equal((await post("/api/installer/install", { adminEmail: "owner@example.invalid", adminPassword: "fixture-owner-password", companyName: "Fixture Owner" }, { "X-Install-Token": token })).status, 200);
  assert.equal(await count(), 1);
  assert.equal((await post("/api/installer/install", { adminEmail: "second@example.invalid", adminPassword: "fixture-owner-password", companyName: "Fixture Owner" }, { "X-Install-Token": token })).status, 403);
  const signed = await post("/api/auth/register", signup);
  assert.equal(signed.status, 200);
  const data = await signed.json();
  assert.equal(data.user.role, "user");
  assert.ok(data.token);
  assert.equal(await count(), 2);
  assert.deepEqual((await pool.query("select role,count(*)::int n from users group by role order by role")).rows, [{ role: "admin", n: 1 }, { role: "user", n: 1 }]);
  console.log("PASS real owner installer commits once; existing signup proof then creates one ordinary user with real session");
} finally { await new Promise(resolve => server.close(resolve)); await pool.end(); if (authPool !== pool) await authPool.end(); }
