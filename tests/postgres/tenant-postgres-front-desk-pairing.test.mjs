// #477: actual PostgreSQL store + mounted native pairing handler. No WordPress or provider calls.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import express from "express";
import pg from "pg";
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from "./support/tenancy-migration-chain.mjs";
import { createPostgresFrontDeskStore } from "../../server/infrastructure/front-desk/store-pg.ts";
import { createFrontDeskService } from "../../server/infrastructure/front-desk/service.ts";
import { createFrontDeskPluginHandlers } from "../../server/routes/core/front-desk-plugin-handlers.ts";
import { withTenant } from "../../server/infrastructure/database/tenant-context.ts";
import { encryptCredentialValue, decryptCredentialValue } from "../../server/utils/credential-crypto.ts";
import { pairingCodeHash, PAIRING_CONTRACT, sign } from "../../server/infrastructure/front-desk/contract.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const SITE = "local-pairing-fixture";
const OTHER = "local-other-site";

test("native pairing prepares a valid signed answer before consuming code or revoking the old holder", { skip: !enabled }, async () => {
  const scratch = await createScratchDatabase();
  const pool = new pg.Pool({ connectionString: scratch.url });
  let server;
  try {
    await ensureRestrictedRole(pool);
    await pool.query(readMigration("0030_tzfd_site_connections"));
    const good = { CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString("base64") };
    const wrong = { CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString("base64") };
    let decryptEnv = good;
    const logged = [];
    const store = createPostgresFrontDeskStore({ pool, inTenant: (company, fn) => withTenant(pool, company, fn) });
    const service = createFrontDeskService({
      store, featureEndpoint: "https://titanzero.pro/api/tzfd/v1/ai", model: null, meter: null,
      crypto: { encrypt: plain => encryptCredentialValue(plain, good), decrypt: stored => decryptCredentialValue(stored, decryptEnv) },
    });
    const app = express();
    app.use(express.json({ verify(req, _res, raw) { req.rawBody = Buffer.from(raw); } }));
    app.post("/api/tzfd/pair", createFrontDeskPluginHandlers(service, (message, error) => logged.push({ message, error })).pair);
    server = await new Promise(resolve => {
      const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });
    const url = `http://127.0.0.1:${server.address().port}/api/tzfd/pair`;
    async function pair(code, site = SITE) {
      const nonce = randomBytes(16).toString("hex");
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-tzfd-contract": PAIRING_CONTRACT },
        body: JSON.stringify({ contract: PAIRING_CONTRACT, site, nonce, code }) });
      return { status: res.status, headers: res.headers, body: await res.text(), nonce };
    }
    const state = async id => (await pool.query(
      "SELECT status, site_id, pairing_code_hash, pairing_expires_at IS NOT NULL AS live_code, revoked_at IS NOT NULL AS revoked FROM tzfd_site_connections WHERE id=$1", [id])).rows[0];
    const assertPending = async row => assert.deepEqual(await state(row.id), {
      status: "pending", site_id: null, pairing_code_hash: pairingCodeHash(row.pairingCode), live_code: true, revoked: false,
    });
    const assertActive = async (row, site) => assert.deepEqual(await state(row.id), {
      status: "active", site_id: site, pairing_code_hash: null, live_code: false, revoked: false,
    });
    const assertReply = (response, secret) => {
      assert.equal(response.status, 200, response.body);
      assert.equal(response.headers.get("x-tzfd-signature"),
        sign(secret, response.headers.get("x-tzfd-timestamp"), response.nonce, response.body));
    };

    const first = await service.createConnection(A, "fixture-a", "first");
    assertReply(await pair(first.pairingCode), first.siteSecret);
    await assertActive(first, SITE);
    const next = await service.createConnection(A, "fixture-a", "replacement");
    const { rows: [cipher] } = await pool.query("SELECT secret_ciphertext FROM tzfd_site_connections WHERE id=$1", [next.id]);
    for (const env of [{}, wrong]) {
      decryptEnv = env;
      const bad = await pair(next.pairingCode);
      assert.equal(bad.status, 503);
      assert.deepEqual(JSON.parse(bad.body), { error: "unavailable" });
      await assertPending(next);
      await assertActive(first, SITE);
    }
    decryptEnv = good;
    await pool.query("UPDATE tzfd_site_connections SET secret_ciphertext='corrupt-fixture' WHERE id=$1", [next.id]);
    assert.equal((await pair(next.pairingCode)).status, 503);
    await assertPending(next);
    await assertActive(first, SITE);
    // Well-formed encryption with a non-site-secret plaintext must also fail closed.
    await pool.query("UPDATE tzfd_site_connections SET secret_ciphertext=$2 WHERE id=$1", [next.id, encryptCredentialValue("not-a-site-secret", good)]);
    assert.equal((await pair(next.pairingCode)).status, 503);
    await assertPending(next);
    await assertActive(first, SITE);
    await pool.query("UPDATE tzfd_site_connections SET secret_ciphertext=$2 WHERE id=$1", [next.id, cipher.secret_ciphertext]);

    // Recovered key/ciphertext: only one concurrent claimant gets a signed response.
    const concurrent = await Promise.all([pair(next.pairingCode), pair(next.pairingCode)]);
    assert.deepEqual(concurrent.map(x => x.status).sort(), [200, 404]);
    assertReply(concurrent.find(x => x.status === 200), next.siteSecret);
    await assertActive(next, SITE);
    assert.equal((await state(first.id)).status, "revoked");
    assert.equal((await state(first.id)).revoked, true);

    const other = await service.createConnection(B, "fixture-b", "other company");
    const conflict = await pair(other.pairingCode);
    assert.equal(conflict.status, 409);
    assert.deepEqual(JSON.parse(conflict.body), { error: "site_in_use" });
    await assertPending(other);
    await assertActive(next, SITE);
    assertReply(await pair(other.pairingCode, OTHER), other.siteSecret);
    await assertActive(other, OTHER);

    // A fresh code on an already-bound connection cannot be moved to a different site.
    assert.equal(await service.newPairingCode(B, next.id), null);
    assert.equal(await service.revokeConnection(B, next.id), false);
    await assertActive(next, SITE);
    const rePair = await service.newPairingCode(A, next.id);
    assert.equal((await pair(rePair.pairingCode, "wrong-site")).status, 409);
    assertReply(await pair(rePair.pairingCode), next.siteSecret);
    await assertActive(next, SITE);
    assert.equal(await service.revokeConnection(A, next.id), true);
    assert.equal(await service.newPairingCode(A, next.id), null);
    assert.equal((await state(next.id)).status, "revoked");
    assert.deepEqual(logged, [], "handled credential failures never reach logger with secrets");
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await pool.end();
    await scratch.drop();
  }
});
