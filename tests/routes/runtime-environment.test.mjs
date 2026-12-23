import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
// Pools are lazy; loopback port 1 is deliberately unusable. Never call connect/query.
const main = "postgres://fixture@127.0.0.1:1/fixture_stage";
const auth = "postgres://fixture@127.0.0.1:1/fixture_stage_auth";
const fileMain = "postgres://fixture@127.0.0.1:1/fixture_file";
const fileAuth = "postgres://fixture@127.0.0.1:1/fixture_file_auth";

function run({ env = {}, file = "", code, args = [] }) {
  const dir = mkdtempSync(join(tmpdir(), "tz-env-"));
  try {
    const config = join(dir, ".env");
    writeFileSync(config, file);
    return spawnSync(process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", code, "--", ...args],
      {
        cwd: root,
        // Do not inherit deployment/model/provider credentials into this subprocess.
        env: { PATH: process.env.PATH, HOME: dir, DOTENV_CONFIG_PATH: config, ...env },
        encoding: "utf8", timeout: 60000,
      });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const poolProbe = `
  await import("./server/pre-boot.ts");
  const { pool, authPool } = await import("./server/db.ts");
  const name = url => new URL(url).pathname.slice(1);
  console.log("PROBE:" + JSON.stringify({
    main: name(pool.options.connectionString), auth: name(authPool.options.connectionString),
    shared: pool === authPool, port: process.env.PORT,
    isolated: process.env.AUTH_SECRETS_ISOLATED,
    connections: pool.totalCount + (authPool === pool ? 0 : authPool.totalCount)
  }));
  await pool.end();
  if (authPool !== pool) await authPool.end();
`;
const file = `DATABASE_URL=${fileMain}\nAUTH_DATABASE_URL=${fileAuth}\nPORT=5000\nAUTH_SECRETS_ISOLATED=false\n`;
const resultOf = r => {
  assert.equal(r.status, 0, r.stderr);
  const line = r.stdout.split("\n").find(x => x.startsWith("PROBE:"));
  assert.ok(line, r.stdout);
  return JSON.parse(line.slice(6));
};

test("staging boot cannot restore production-like file database, auth, isolation or port through stale override", () => {
  const r = run({ file, env: {
    NODE_ENV: "production", DEPLOY_ENV: "staging", DOTENV_CONFIG_OVERRIDE: "false",
    DATABASE_URL: main, AUTH_DATABASE_URL: "", AUTH_SECRETS_ISOLATED: "false", PORT: "5050",
  }, code: poolProbe });
  assert.deepEqual(resultOf(r), {
    main: "fixture_stage", auth: "fixture_stage", shared: true, port: "5050",
    isolated: "false", connections: 0,
  });
});

test("production explicit main and separate auth URLs win even with override requested through CLI", () => {
  const r = run({ file, args: ["dotenv_config_override=true"], env: {
    NODE_ENV: "production", DATABASE_URL: main, AUTH_DATABASE_URL: auth, PORT: "5050",
    AUTH_SECRETS_ISOLATED: "false",
  }, code: poolProbe });
  assert.deepEqual(resultOf(r), {
    main: "fixture_stage", auth: "fixture_stage_auth", shared: false, port: "5050",
    isolated: "false", connections: 0,
  });
});

test("production still loads file defaults when no explicit value exists", () => {
  const r = run({ file, env: { NODE_ENV: "production" }, code: poolProbe });
  assert.deepEqual(resultOf(r), {
    main: "fixture_file", auth: "fixture_file_auth", shared: false, port: "5000",
    isolated: "false", connections: 0,
  });
});

test("development retains intentional dotenv override and file defaults", () => {
  const r = run({ file, env: {
    NODE_ENV: "development", DOTENV_CONFIG_OVERRIDE: "true",
    DATABASE_URL: main, AUTH_DATABASE_URL: auth, PORT: "5050", AUTH_SECRETS_ISOLATED: "false",
  }, code: poolProbe });
  assert.deepEqual(resultOf(r), {
    main: "fixture_file", auth: "fixture_file_auth", shared: false, port: "5000",
    isolated: "false", connections: 0,
  });
});

test("staging refuses absent explicit database or auth override and the production port before loading file defaults", () => {
  const valid = { NODE_ENV: "production", DEPLOY_ENV: "staging", DATABASE_URL: main,
    AUTH_DATABASE_URL: "", PORT: "5050" };
  for (const patch of [{ DATABASE_URL: "" }, { AUTH_DATABASE_URL: undefined }, { PORT: "5000" }]) {
    const env = { ...valid, ...patch };
    if (env.AUTH_DATABASE_URL === undefined) delete env.AUTH_DATABASE_URL;
    const r = run({ file, env, code: poolProbe });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Staging requires explicit database, auth override and non-production port/);
    assert.doesNotMatch(r.stdout, /PROBE:/);
  }
});

test("file-only staging refuses before applying database or port defaults to process.env", () => {
  const code = `
    const before = { db: process.env.DATABASE_URL, auth: process.env.AUTH_DATABASE_URL,
      port: process.env.PORT, deploy: process.env.DEPLOY_ENV };
    try { await import("./server/pre-boot.ts"); throw Error("Unexpected boot success"); }
    catch (error) {
      const unchanged = before.db === process.env.DATABASE_URL && before.auth === process.env.AUTH_DATABASE_URL &&
        before.port === process.env.PORT && before.deploy === process.env.DEPLOY_ENV;
      console.log("STAGING_REFUSED_WITH_UNCHANGED_ENV:" + unchanged);
      throw error;
    }
  `;
  const stageFile = `DEPLOY_ENV=staging\n${file}`;
  for (const env of [
    {},
    { NODE_ENV: "production" },
    { NODE_ENV: "development", DOTENV_CONFIG_OVERRIDE: "true", DATABASE_URL: main, AUTH_DATABASE_URL: auth, PORT: "5050" },
    { NODE_ENV: "production", DATABASE_URL: main, AUTH_DATABASE_URL: "", PORT: "5050" },
  ]) {
    const r = run({ file: stageFile, env, code });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Staging requires explicit DEPLOY_ENV=staging/);
    assert.match(r.stdout, /STAGING_REFUSED_WITH_UNCHANGED_ENV:true/);
    assert.doesNotMatch(r.stderr, /fixture_(stage|file)/);
  }
});

test("explicit production marker remains production when a staging marker exists only in a non-override file", () => {
  const r = run({ file: `DEPLOY_ENV=staging\n${file}`, env: {
    DEPLOY_ENV: "production", DATABASE_URL: main, AUTH_DATABASE_URL: auth, PORT: "5050"
  }, code: poolProbe });
  assert.deepEqual(resultOf(r), {
    main: "fixture_stage", auth: "fixture_stage_auth", shared: false, port: "5050",
    isolated: "false", connections: 0,
  });
});

test("pre-boot sees hosted-console key from dotenv before any model runtime loads", () => {
  const r = run({ file: "VOLTAGENT_SECRET_KEY=fixture-disabled-key\n", env: { NODE_ENV: "production" },
    code: 'await import("./server/pre-boot.ts")' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /VoltOps is disabled.*VOLTAGENT_SECRET_KEY/);
  assert.doesNotMatch(r.stderr, /fixture-disabled-key/);
});
