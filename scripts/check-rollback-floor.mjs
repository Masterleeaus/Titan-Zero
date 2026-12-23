/**
 * Rollback floor check on a disposable PostgreSQL server (issue #700).
 *
 * Steps:
 *   1. Refuse unless ROLLBACK_PG_DISPOSABLE=true and ROLLBACK_PG_URL is set. The script creates its own
 *      scratch database on that server and drops it at the end; the database in the URL is not touched.
 *   2. Build the full chain: base schema 0000_damp_spectrum.sql, then scripts/run-safe-migration.mjs twice.
 *      The second run gives the steady state that every later run of the runner reproduces, so it is the
 *      state a re-apply has to come back to.
 *   3. Run the 0014 down file first: it must refuse, and the schema must be unchanged (guard + transaction).
 *   4. Probe the exact retained security down refusal and prove no change; then test older down files in this disposable database
 *      while preserving the retained security repair. Every other down must succeed.
 *   5. Run the 0014 down file again: it must still refuse and change nothing (the retained invoice tables
 *      from 0048 point at its tables).
 *   6. Re-apply with scripts/run-safe-migration.mjs and compare the schema with step 2.
 *
 * The documented floor is in docs/MIGRATION_ROLLBACK.md. The database URL is never printed.
 *
 * Usage: ROLLBACK_PG_DISPOSABLE=true ROLLBACK_PG_URL=postgres://... node scripts/check-rollback-floor.mjs
 * Exit 0 when every step passes, 1 on any failure, 2 on bad setup.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = resolve(root, 'migrations');

/** Lowest migration whose down file is supported. Its own down and every later one may run; earlier ones stay. */
export const ROLLBACK_FLOOR = '0015_company_quiet_hours.sql';
/** The first migration below the floor. Its down file must refuse on a fully built database. */
export const BELOW_FLOOR = '0014_workforce_tool_tables.sql';
/** Security rollback intentionally refuses. Only the disposable regression may continue probing historical downs
 * while retaining this migration. A real operator must stop at the refusal and assess recovery. */
export const RETAINED_SECURITY_DOWNS = Object.freeze({
  '0095_approvals_tenant_authority.down.sql': Object.freeze({ code: '55000', message: 'Approval tenant authority must remain enforced during application rollback' }),
});

/** Manifest file names, in the order scripts/run-safe-migration.mjs applies them. */
export function manifestFiles(source = readFileSync(resolve(root, 'scripts/run-safe-migration.mjs'), 'utf8')) {
  const start = source.indexOf('const MIGRATIONS = [');
  if (start === -1) throw new Error('MIGRATIONS manifest not found in run-safe-migration.mjs');
  const end = source.indexOf('];', start);
  return [...source.slice(start, end).matchAll(/file:\s*'([^']+)'/g)].map((m) => m[1]);
}

export function downFileFor(file) {
  return file.replace(/\.sql$/, '.down.sql');
}

/**
 * Down files to run for a rollback to the floor: every manifest entry from the floor onwards that has a
 * down file, newest first.
 */
export function rollbackOrder(files, floor = ROLLBACK_FLOOR, hasDown = (f) => existsSync(resolve(migrationsDir, f))) {
  const at = files.indexOf(floor);
  if (at === -1) throw new Error(`floor ${floor} is not in the manifest`);
  return files.slice(at).map(downFileFor).filter(hasDown).reverse();
}

const CATALOG_QUERIES = {
  tables: `SELECT c.relname || ' rls=' || c.relrowsecurity || ' force=' || c.relforcerowsecurity AS item
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r','p')`,
  columns: `SELECT table_name || '.' || column_name || ' ' || data_type || ' null=' || is_nullable
                   || ' default=' || coalesce(column_default, '') AS item
            FROM information_schema.columns WHERE table_schema = 'public'`,
  indexes: `SELECT indexdef AS item FROM pg_indexes WHERE schemaname = 'public'`,
  constraints: `SELECT conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS item
                FROM pg_constraint WHERE connamespace = 'public'::regnamespace`,
  policies: `SELECT tablename || ' ' || policyname || ' ' || cmd || ' ' || array_to_string(roles, ',')
                    || ' using=' || coalesce(qual, '') || ' check=' || coalesce(with_check, '') AS item
             FROM pg_policies WHERE schemaname = 'public'`,
  grants: `SELECT table_name || ' ' || grantee || ' ' || privilege_type AS item
           FROM information_schema.role_table_grants WHERE table_schema = 'public'`,
  views: `SELECT viewname || ' ' || md5(definition) AS item FROM pg_views WHERE schemaname = 'public'`,
};

export async function catalog(client) {
  const out = {};
  for (const [key, sql] of Object.entries(CATALOG_QUERIES)) {
    const { rows } = await client.query(sql);
    out[key] = rows.map((r) => r.item).sort();
  }
  return out;
}

/** Differences between two catalogs, as readable lines. Empty when they match. */
export function diffCatalog(before, after) {
  const lines = [];
  for (const key of Object.keys(before)) {
    const a = new Set(before[key]);
    const b = new Set(after[key] ?? []);
    for (const item of a) if (!b.has(item)) lines.push(`${key}: missing ${item}`);
    for (const item of b) if (!a.has(item)) lines.push(`${key}: extra ${item}`);
  }
  return lines;
}

function mask(url) {
  return url.replace(/\/\/([^:@/]+):[^@]*@/, '//$1:****@');
}

function runMigrations(url) {
  return new Promise((ok) => {
    const child = spawn(process.execPath, ['scripts/run-safe-migration.mjs'], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: url },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => ok({ code, out }));
  });
}

/** Runs one down file. Returns null on success or the SQLSTATE/message; rolls back an aborted transaction. */
async function runDown(client, file) {
  try {
    await client.query(readFileSync(resolve(migrationsDir, file), 'utf8'));
    return null;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    return { code: error.code, message: error.message };
  }
}

async function main() {
  const fail = (message, code = 1) => {
    console.error(`ROLLBACK FLOOR CHECK FAILED: ${message}`);
    process.exitCode = code;
  };
  const baseUrl = process.env.ROLLBACK_PG_URL || '';
  if (process.env.ROLLBACK_PG_DISPOSABLE !== 'true' || !baseUrl) {
    fail('set ROLLBACK_PG_DISPOSABLE=true and ROLLBACK_PG_URL to a disposable server', 2);
    return;
  }
  const { default: pg } = await import('pg');
  const name = `rollback_floor_${process.pid}_${Date.now().toString(36)}`;
  const admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.query(`DO $r$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'desk_app') THEN CREATE ROLE desk_app NOLOGIN; END IF;
  END $r$;`);
  const scratch = new URL(baseUrl);
  scratch.pathname = `/${name}`;
  const url = scratch.toString();
  console.log(`scratch database ${name} on ${mask(baseUrl)}`);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const files = manifestFiles();
    const order = rollbackOrder(files);
    const belowFloor = downFileFor(BELOW_FLOOR);

    await client.query(readFileSync(resolve(migrationsDir, '0000_damp_spectrum.sql'), 'utf8'));
    for (const pass of ['first', 'second']) {
      const run = await runMigrations(url);
      if (run.code !== 0) return fail(`${pass} migration run failed:\n${run.out.slice(-2000)}`);
    }
    const built = await catalog(client);
    console.log(`OK   chain built: ${built.tables.length} tables`);

    const early = await runDown(client, belowFloor);
    if (!early || !/0014 down refused/.test(early.message)) {
      return fail(`${belowFloor} should refuse on a full database, got: ${early?.message ?? 'success'}`);
    }
    const afterRefusal = diffCatalog(built, await catalog(client));
    if (afterRefusal.length) return fail(`${belowFloor} refused but changed the schema:\n${afterRefusal.join('\n')}`);
    console.log(`OK   ${belowFloor} refuses and changes nothing`);

    // This is a destructive scratch-only regression, NOT a production rollback plan.
    // Probe the deliberately non-reversible security repair in its actual order.
    // Verify the exact refusal and complete catalog before testing older downs;
    // the security boundary remains in place. No other down error is accepted.
    for (const file of Object.keys(RETAINED_SECURITY_DOWNS)) {
      if (!order.includes(file)) return fail(`${file} retained-security down missing from the rollback manifest`);
    }
    for (const file of order) {
      const retained = RETAINED_SECURITY_DOWNS[file];
      if (retained) {
        const before = await catalog(client);
        const error = await runDown(client, file);
        if (!error || error.code !== retained.code || error.message !== retained.message) {
          return fail(`${file} must refuse with its exact declared security error; got ${error?.code ?? 'success'} ${error?.message ?? ''}`);
        }
        const difference = diffCatalog(before, await catalog(client));
        if (difference.length) return fail(`${file} refused but changed the schema:\n${difference.join('\n')}`);
        console.log(`OK   ${file} refuses and preserves the security repair; continuing historical checks only in scratch`);
        continue;
      }
      const error = await runDown(client, file);
      if (error) return fail(`${file} failed: ${error.message}`);
    }
    const rolledBack = await catalog(client);
    // Historical testing must not weaken the retained approval authority along the way.
    const approvalBoundary = snapshot => Object.fromEntries(['tables','policies','grants'].map(key => [key,
      snapshot[key].filter(item => /^(?:approvals|approval_rules) /.test(item)),
    ]));
    const retainedBoundaryDiff = diffCatalog(approvalBoundary(built), approvalBoundary(rolledBack));
    if (retainedBoundaryDiff.length) return fail(`historical downs changed the retained approval boundary:\n${retainedBoundaryDiff.join('\n')}`);
    console.log(`OK   historical downs tested to the floor with retained security repair: ${rolledBack.tables.length} tables left`);

    const late = await runDown(client, belowFloor);
    if (!late || !/0014 down refused/.test(late.message)) {
      return fail(`${belowFloor} should still refuse at the floor, got: ${late?.message ?? 'success'}`);
    }
    if (diffCatalog(rolledBack, await catalog(client)).length) return fail(`${belowFloor} refused but changed the schema`);
    console.log(`OK   ${belowFloor} still refuses at the floor`);

    const reapply = await runMigrations(url);
    if (reapply.code !== 0) return fail(`re-apply failed:\n${reapply.out.slice(-2000)}`);
    const restored = diffCatalog(built, await catalog(client));
    if (restored.length) return fail(`re-apply did not restore the schema:\n${restored.slice(0, 50).join('\n')}`);
    console.log('OK   re-apply restores the same schema');
    console.log('ROLLBACK FLOOR CHECK PASSED');
  } finally {
    await client.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await admin.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`ROLLBACK FLOOR CHECK FAILED: ${error.message}`);
    process.exitCode = 1;
  });
}
