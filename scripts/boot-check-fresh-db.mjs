/**
 * Boot check against a fresh native PostgreSQL database (issue #124).
 *
 * Steps:
 *   1. Refuse unless BOOT_PG_DISPOSABLE=true and BOOT_PG_URL points at an EMPTY database.
 *   2. Apply the base schema migrations/0000_damp_spectrum.sql (the manifest does not include it).
 *   3. Run scripts/run-safe-migration.mjs, which applies the manifest in its listed order.
 *   4. Check that every table, column and index in shared/schema.ts exists (scripts/check-schema-drift.mjs, #696).
 *   5. Start the built server (dist/index.js) and wait for "serving on port" and HTTP 200 on /health.
 *   6. Sign in a seeded user and make one company-scoped request (scripts/smoke-sign-in.mjs, #696).
 *
 * Needs `npm run build` to have produced dist/index.js first.
 * The database URL and secrets are never printed; only the masked host and the outcome are logged.
 *
 * Usage: BOOT_PG_DISPOSABLE=true BOOT_PG_URL=postgres://... node scripts/boot-check-fresh-db.mjs
 * Exit 0 when every step passes, 1 on any failure, 2 on bad setup.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { compareSchema, declaredTables, liveSchema } from './check-schema-drift.mjs';
import { runSignInSmoke } from './smoke-sign-in.mjs';
import { summarizeMigrationResults } from './migration-result-summary.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE_SCHEMA = resolve(root, 'migrations/0000_damp_spectrum.sql');
const BOOT_TIMEOUT_MS = 120_000;
const ACADEMY_PUBLICATION = 'e375c7fdce29da8e56b50598b021e025a523c39258d3909e16a9c233a72fb27b';

function mask(url) {
  return url.replace(/\/\/([^:@/]+):[^@]*@/, '//$1:****@');
}

function fail(message, code = 1) {
  console.error(`BOOT CHECK FAILED: ${message}`);
  process.exit(code);
}

async function freePort() {
  return new Promise((ok, err) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', err);
    srv.listen(0, () => {
      const { port } = srv.address();
      srv.close(() => ok(port));
    });
  });
}

function run(cmd, args, env, label) {
  return new Promise((ok) => {
    const child = spawn(cmd, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => ok({ code, out, label }));
  });
}

async function assertEmpty(client) {
  const { rows } = await client.query(
    "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'",
  );
  if (rows[0].n !== 0) fail(`database is not empty (${rows[0].n} tables in public). Use a fresh database.`, 2);
}

async function applyBaseSchema(client) {
  if (!existsSync(BASE_SCHEMA)) fail(`missing ${BASE_SCHEMA}`);
  try {
    await client.query(readFileSync(BASE_SCHEMA, 'utf8'));
  } catch (error) {
    fail(`base schema 0000_damp_spectrum.sql failed: ${error.message}`);
  }
  console.log('OK   base schema applied: 0000_damp_spectrum.sql');
}

async function applyManifest(url) {
  const result = await run(process.execPath, [resolve(root, 'scripts/run-safe-migration.mjs')], { DATABASE_URL: url }, 'migrations');
  if (result.code !== 0) console.error(result.out.split('\n').slice(-30).join('\n'));
  let summary;
  try { summary = summarizeMigrationResults(result.out); }
  catch { fail('Manifest migration result evidence is invalid; committed file count unknown'); }
  if (result.code !== 0) {
    fail(`manifest migrations exited ${result.code}; ${summary.applied} file(s) confirmed applied by result markers before the failure`);
  }
  if (summary.failed || !summary.applied || summary.applied !== summary.attempted) fail('Manifest reported success without valid applied migration results');
  console.log(`OK   manifest migrations applied in order: ${summary.applied} file(s)`);
}

async function checkDrift(url) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  let result;
  try {
    result = compareSchema(await declaredTables(), await liveSchema(client));
  } finally {
    await client.end();
  }
  const missing = [
    ...result.missingTables.map((t) => `table ${t}`),
    ...result.missingColumns.map((c) => `column ${c}`),
    ...result.missingIndexes.map((i) => `index ${i}`),
  ];
  if (missing.length) {
    console.error(missing.slice(0, 40).join('\n'));
    fail(`${missing.length} table(s), column(s) or index(es) in shared/schema.ts are not created by the migration chain`);
  }
  console.log('OK   every table, column and index in shared/schema.ts exists after the migrations');
  await checkAuthTableRls(url);
}

// Sign-in and account tables that 0031 used to skip on a fresh database (no company_id column then).
// users is not here on purpose: one person can belong to several companies, so 0031 does not put the
// identity table itself under a single-company policy.
export const MVP_AUTH_RLS_TABLES = ['refresh_tokens', 'otp_verifications', 'user_subscriptions', 'notifications', 'payment_webhook_queue'];

async function checkAuthTableRls(url) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT c.relname, c.relrowsecurity,
              EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = c.relname || '_tenant_boundary') AS has_policy
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`,
      [MVP_AUTH_RLS_TABLES],
    );
    const ok = new Set(rows.filter((r) => r.relrowsecurity && r.has_policy).map((r) => r.relname));
    const missing = MVP_AUTH_RLS_TABLES.filter((t) => !ok.has(t));
    if (missing.length) fail(`row-level security is not on for: ${missing.join(', ')}`);
  } finally {
    await client.end();
  }
  console.log(`OK   row-level security and the tenant policy are on for ${MVP_AUTH_RLS_TABLES.join(', ')}`);
}

function academyExpected() {
  const bytes = readFileSync(resolve(root, 'server/workforce/courses/curriculum-port/pass-01/CURRICULUM-PORT-MANIFEST.json'));
  if (createHash('sha256').update(bytes).digest('hex') !== ACADEMY_PUBLICATION) throw new Error('Academy boot release pin changed; review the publication before updating the pin');
  const manifest = JSON.parse(bytes);
  const counts = Object.fromEntries(manifest.courseCatalog.map(course => [course.courseId, 0]));
  for (const entry of manifest.lessonInventory) {
    for (const id of new Set(entry.targetCourseIds)) {
      if (!Object.hasOwn(counts, id)) throw new Error('Unknown approved Academy course');
      counts[id]++;
    }
  }
  if (Object.keys(counts).length !== 23 || manifest.lessonInventory.length !== 759 || Object.values(counts).reduce((a, b) => a + b, 0) !== 4055) throw new Error('Approved Academy cohort changed');
  return { publication: ACADEMY_PUBLICATION, counts };
}

async function academyReceipt(url, academy) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query('SELECT manifest_sha256,approved_count,staged_count,imported_at::text FROM public.academy_publication_packages');
    if (rows.length !== 1 || rows[0].manifest_sha256 !== academy.publication || rows[0].approved_count !== 759 || rows[0].staged_count !== 759) throw new Error('Academy mount receipt missing or wrong');
    const { rows: [totals] } = await client.query('SELECT (SELECT count(*)::int FROM public.academy_lesson_revisions) AS revisions,(SELECT count(*)::int FROM public.academy_publication_placements) AS placements');
    if (totals.revisions !== 759 || totals.placements !== 4055) throw new Error('Academy mount counts changed');
    const { rows: tracks } = await client.query('SELECT course_id,count(*)::int AS n FROM public.academy_publication_placements WHERE manifest_sha256=$1 GROUP BY course_id', [academy.publication]);
    if (tracks.length !== 23 || tracks.some(row => academy.counts[row.course_id] !== row.n)) throw new Error('Academy track placements changed');
    return rows[0].imported_at;
  } finally {
    await client.end();
  }
}

async function bootServer(url, academy) {
  const distEntry = resolve(root, 'dist/index.js');
  if (!existsSync(distEntry)) fail('dist/index.js is missing. Run `npm run build` first.', 2);
  const port = await freePort();
  const child = spawn(process.execPath, [distEntry], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      DATABASE_URL: url,
      TITAN_ACADEMY_MANIFEST_SHA256: academy.publication,
      // CI-only placeholder for the production JWT_SECRET check. Not a real secret.
      JWT_SECRET: process.env.JWT_SECRET || 'boot-check-placeholder-jwt-secret-not-real',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const started = Date.now();
  let ready = false;
  let healthy = false;
  let smokeError = null;
  try {
    while (Date.now() - started < BOOT_TIMEOUT_MS) {
      if (child.exitCode !== null) break;
      if (!ready && /serving on port/.test(log)) ready = true;
      if (ready) {
        try {
          const res = await fetch(`http://127.0.0.1:${port}/health`);
          if (res.status === 200) {
            healthy = true;
            break;
          }
        } catch {
          // not accepting connections yet
        }
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (ready && healthy) {
      console.log(`OK   server ready on port ${port} and /health returned 200 in ${Math.round((Date.now() - started) / 1000)}s`);
      try {
        await runSignInSmoke(`http://127.0.0.1:${port}`, url, academy);
      } catch (error) {
        smokeError = error;
      }
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGTERM');
      const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
      try { await stopped; } finally { clearTimeout(timeout); }
    }
  }
  if (!ready || !healthy) {
    console.error(log.split('\n').slice(-40).join('\n'));
    fail(`server did not reach ready within ${BOOT_TIMEOUT_MS / 1000}s (ready=${ready}, health=${healthy}, exit=${child.exitCode})`);
  }
  const expectedRoles = readdirSync(resolve(root, 'server/workforce/catalogue/roles')).filter(name => name.endsWith('.ts') && !name.endsWith('.d.ts') && !name.startsWith('_')).length;
  const loadedRoles = /\[workforce\] role catalogue loaded: (\d+) roles/.exec(log);
  if (expectedRoles < 1 || !loadedRoles || Number(loadedRoles[1]) < expectedRoles) {
    fail(`built server did not load the packaged role catalogue (expected at least ${expectedRoles}, observed ${loadedRoles?.[1] ?? 'none'})`);
  }
  console.log(`OK   built server loaded ${loadedRoles[1]} workforce catalogue roles`);
  if (smokeError) {
    console.error(log.split('\n').slice(-40).join('\n'));
    fail(`sign-in on the fresh database failed: ${smokeError.message}`);
  }
}

async function main() {
  if (process.env.BOOT_PG_DISPOSABLE !== 'true') fail('requires BOOT_PG_DISPOSABLE=true (never run against a persistent database)', 2);
  const url = process.env.BOOT_PG_URL;
  if (!url) fail('BOOT_PG_URL is required', 2);
  console.log(`Boot check target: ${mask(url)}`);

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await assertEmpty(client);
    await applyBaseSchema(client);
  } finally {
    await client.end();
  }
  await applyManifest(url);
  await checkDrift(url);
  const academy = academyExpected();
  await bootServer(url, academy);
  const firstReceipt = await academyReceipt(url, academy);
  await bootServer(url, academy);
  if (await academyReceipt(url, academy) !== firstReceipt) throw new Error('Academy mount receipt changed on restart');
  console.log('OK   Academy exact 23 tracks, 759 records, 4055 placements and unchanged receipt across restart');
  console.log('PASS boot check on a fresh database');
}

main().catch((error) => fail(error.message));
