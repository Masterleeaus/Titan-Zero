/**
 * Backup, restore and repeat-run check on a disposable PostgreSQL server (issue #254, release evidence for #473).
 *
 * Steps:
 *   1. Refuse unless RESTORE_PG_DISPOSABLE=true and RESTORE_PG_URL is set. The script creates two scratch databases
 *      on that server and drops both at the end; the database in the URL is not touched.
 *   2. Build the full chain on the source database: base schema 0000_damp_spectrum.sql, then
 *      scripts/run-safe-migration.mjs twice (the second run is the steady state every later run reproduces).
 *   3. Seed two companies through the real guards and triggers: customer, job, visit, approved quote, completed job,
 *      issued invoice, then receipts with evidence written as desk_app pinned to the company (as the API does).
 *      Company A ends partly paid with one receipt, company B fully paid with two.
 *   4. Back up with the command deploy.sh uses (pg_dump --format=custom --no-owner), list the archive, and restore it
 *      into a fresh database with pg_restore --no-owner --single-transaction --exit-on-error.
 *   5. Compare the restored database with the source: schema catalog (tables and RLS flags, columns, indexes,
 *      constraints, policies, grants, views, triggers and functions) and a checksum of every row of every table.
 *   6. On the restored copy: every invoice's paid_cents equals its receipt ledger, the payment trigger still applies a
 *      new receipt, the receipt ledger still refuses an update, and under the restricted desk_app role each company
 *      sees only its own invoices and receipts, and nothing without a company.
 *   7. Run scripts/run-safe-migration.mjs again on the restored copy (repeat). The schema and every row must be
 *      unchanged, except the 0039 Central sign-in archive log, which gains one empty row per run (see REPEAT_LOG_TABLE).
 *
 * pg_dump and pg_restore must match the server's major version: a newer client writes settings (for example
 * transaction_timeout from 17) that an older server refuses on restore. RESTORE_PG_BIN may name the client's bin folder.
 *
 * Not covered: upgrade from the deployed predecessor (its commit is not recorded in the repository) and a restore on
 * staging (#702). The database URL is never printed.
 *
 * Usage: RESTORE_PG_DISPOSABLE=true RESTORE_PG_URL=postgres://... node scripts/check-backup-restore.mjs
 * Exit 0 when every step passes, 1 on any failure, 2 on bad setup.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isIP } from 'node:net';
import { catalog, diffCatalog } from './check-rollback-floor.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SAFE_DB = /^[a-z_][a-z0-9_]{0,62}$/;

// Node pg and libpq deliberately parse some URI query parameters differently.
// In particular libpq treats ?dbname= as a target override even after our path
// changes to the scratch name. Reject ambiguous identities before any client
// connection, database creation, dump, restore or cleanup. This does not prove
// the server is disposable: the operator and the explicit flag still must.
const BAD_RESTORE_URL = 'RESTORE_PG_URL must identify one explicit disposable PostgreSQL endpoint without target overrides';
const RESTORE_SSL_MODES = new Set(['disable', 'require', 'verify-ca', 'verify-full']);
// libpq consults inherited connection defaults in addition to the URI. In
// particular PGHOSTADDR can override where it actually connects while Node pg
// uses the URI host. A service definition or startup options can also change
// the effective target/session. Require a clean, explicit disposable context.
export const RESTORE_UNSAFE_PG_ENV = Object.freeze([
  'PGHOST', 'PGHOSTADDR', 'PGPORT', 'PGDATABASE', 'PGUSER',
  'PGSERVICE', 'PGSERVICEFILE', 'PGSYSCONFDIR', 'PGOPTIONS', 'PGSSLMODE', 'PGREQUIRESSL',
]);
export function validateRestoreEnvironment(env = process.env) {
  if (RESTORE_UNSAFE_PG_ENV.some(key => env[key] !== undefined)) {
    throw new Error('Unset inherited PostgreSQL target, service and session overrides before the disposable restore check');
  }
}

// The migration child loads the checkout's .env when present. This is a
// disposable-only utility, so refuse runtime dotenv files rather than read
// or interpret secrets from a potentially live/development checkout.
export function validateRestoreCheckout(directory = root) {
  if (readdirSync(directory).some(name => (name === '.env' || name.startsWith('.env.')) && name !== '.env.example')) {
    throw new Error('Use a clean disposable restore checkout without runtime dotenv files');
  }
}
export function validateRestoreBaseUrl(raw) {
  try {
    if (typeof raw !== 'string' || !raw || [...raw].some(c => c.charCodeAt(0) <= 32 || c.charCodeAt(0) === 127 || c === '\\' || c === '#') || raw.endsWith('?')) throw Error();
    const url = new URL(raw);
    const hostname = url.hostname;
    const hostValid = hostname.startsWith('[') && hostname.endsWith(']')
      ? isIP(hostname.slice(1,-1)) === 6
      : /^[A-Za-z0-9.-]+$/.test(hostname) && hostname !== '.';
    if (!/^postgres(ql)?:$/.test(url.protocol) || !hostValid || !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(decodeURIComponent(url.username)) ||
        !/^\/[A-Za-z0-9_.-]+$/.test(url.pathname) || /^\/\.{1,2}$/.test(url.pathname) || url.hash ||
        decodeURIComponent(url.password).includes('\0')) throw Error();
    const port = url.port || '5432';
    if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) throw Error();
    const entries = [...url.searchParams.entries()];
    if (entries.length > 1 || entries.some(([name, value]) => name !== 'sslmode' || !RESTORE_SSL_MODES.has(value))) throw Error();
    url.port = port;
    // Re-encode only the one known-safe option; never retain the caller's raw query.
    url.search = entries.length ? `?sslmode=${entries[0][1]}` : '';
    return url.toString();
  } catch {
    throw new Error(BAD_RESTORE_URL);
  }
}
export function scratchRestoreUrl(base, name) {
  if (typeof name !== 'string' || !SAFE_DB.test(name)) throw new Error('Invalid scratch database name');
  const url = new URL(validateRestoreBaseUrl(base));
  url.pathname = `/${name}`;
  return url.toString();
}

export const COMPANY_A = 'a0000000-0254-4254-8254-00000000000a';
export const COMPANY_B = 'b0000000-0254-4254-8254-00000000000b';

/** Extra catalog entries the rollback check does not compare, but a restore must keep. */
const EXTRA_CATALOG = {
  triggers: `SELECT tgrelid::regclass || ' ' || tgname || ' enabled=' || tgenabled::text || ' ' || pg_get_triggerdef(oid) AS item
             FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN
               (SELECT c.oid FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace)`,
  functions: `SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || md5(pg_get_functiondef(p.oid)) AS item
              FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f','p')`,
  sequences: `SELECT sequencename || ' last=' || coalesce(last_value::text, 'unset') AS item FROM pg_sequences WHERE schemaname = 'public'`,
};

/**
 * PostgreSQL stores CHECK constraints and trigger WHEN clauses as parsed trees and prints them back on demand. A dump
 * and reload re-parses that text, so the same expression can print with flatter brackets and casts moved inside an
 * ARRAY (for example `ANY ((ARRAY['a'::character varying])::text[])` becomes `ANY (ARRAY[('a'::character varying)::text])`).
 * Comparing with brackets, spaces and those two casts removed keeps every name, operator, column and literal.
 */
export function normaliseExpression(text) {
  return String(text)
    .replace(/::character varying(\[\])?/g, '')
    .replace(/::text(\[\])?/g, '')
    .replace(/[()\s]/g, '');
}

export async function fullCatalog(client) {
  const out = await catalog(client);
  for (const [key, sql] of Object.entries(EXTRA_CATALOG)) {
    out[key] = (await client.query(sql)).rows.map((r) => r.item);
  }
  out.constraints = out.constraints.map(normaliseExpression);
  out.triggers = out.triggers.map(normaliseExpression);
  for (const key of Object.keys(out)) out[key].sort();
  return out;
}

/** Quotes a public table name for SQL; refuses anything that is not a plain identifier. */
export function quoteTable(name) {
  if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_$]*$/.test(name)) throw new Error(`unexpected table name ${JSON.stringify(name)}`);
  return `public."${name}"`;
}

/** Row count and an order-independent checksum of every row, per public table. */
export async function tableChecksums(client) {
  const tables = (await client.query(
    `SELECT c.relname AS name FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p') ORDER BY 1`,
  )).rows.map((r) => r.name);
  const out = {};
  for (const name of tables) {
    const { rows } = await client.query(
      `SELECT count(*)::int AS n, coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') AS sum FROM ${quoteTable(name)} t`,
    );
    out[name] = `${rows[0].n}:${rows[0].sum}`;
  }
  return out;
}

/** Differences between two checksum maps, as readable lines. Empty when they match. */
export function diffChecksums(before, after) {
  const lines = [];
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!(name in after)) lines.push(`${name}: missing after`);
    else if (!(name in before)) lines.push(`${name}: extra after`);
    else if (before[name] !== after[name]) lines.push(`${name}: rows ${before[name].split(':')[0]} -> ${after[name].split(':')[0]}, checksum changed`);
  }
  return lines;
}

/**
 * The runner re-applies every migration on each run. 0018 creates a Central sign-in table again and 0039 archives and
 * drops it, logging an empty archive run each time. That log is the one table a repeat run may add rows to.
 */
export const REPEAT_LOG_TABLE = 'central_signin_archive_runs';
export function withoutRepeatLog(checksums) {
  const { [REPEAT_LOG_TABLE]: _ignored, ...rest } = checksums;
  return rest;
}

/** Every row the repeat run added to the 0039 log must record an empty archive, and no earlier row may change. */
async function repeatLogGrowth(client, before) {
  const beforeCount = Number(String(before[REPEAT_LOG_TABLE] ?? '0:').split(':')[0]);
  const rows = (await client.query(
    `SELECT rows_found::int AS found, rows_archived::int AS archived FROM ${quoteTable(REPEAT_LOG_TABLE)} ORDER BY archived_at`,
  )).rows;
  if (rows.length < beforeCount) return { error: `${REPEAT_LOG_TABLE} lost rows on the repeat run` };
  const added = rows.slice(beforeCount);
  if (added.some((r) => r.found !== 0 || r.archived !== 0)) {
    return { error: `repeat run archived real Central sign-in rows: ${JSON.stringify(added)}` };
  }
  return { added: added.length };
}

/** pg_dump/pg_restore arguments, matching deploy.sh. The URL goes in --dbname, never on its own. */
export function dumpArgs(url, file) {
  return ['--format=custom', '--no-owner', `--file=${file}`, `--dbname=${url}`];
}
export function restoreArgs(url, file) {
  return ['--no-owner', '--single-transaction', '--exit-on-error', `--dbname=${url}`, file];
}

/** Major version from `pg_dump (PostgreSQL) 16.15 (...)`, or null. */
export function majorOf(versionText) {
  const match = String(versionText).match(/\(PostgreSQL\)\s+(\d+)/);
  return match ? Number(match[1]) : null;
}

/**
 * The client binary for the server's major version: RESTORE_PG_BIN if set, else the Debian/Ubuntu versioned folder
 * when it exists, else whatever is on PATH. The caller still checks the version it gets.
 */
export function clientTool(tool, serverMajor, env = process.env, exists = existsSync) {
  if (env.RESTORE_PG_BIN) return join(env.RESTORE_PG_BIN, tool);
  const versioned = `/usr/lib/postgresql/${serverMajor}/bin/${tool}`;
  return exists(versioned) ? versioned : tool;
}

function mask(text) {
  return String(text).replace(/\/\/([^:@/]+):[^@]*@/g, '//$1:****@');
}

function run(command, args, env = {}) {
  return new Promise((ok) => {
    const child = spawn(command, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', (error) => ok({ code: 127, out: error.message }));
    child.on('close', (code) => ok({ code, out }));
  });
}

const runMigrations = (url) => run(process.execPath, ['scripts/run-safe-migration.mjs'], { DATABASE_URL: url });

function insertReceipt(client, companyId, invoiceId, amount, key, method) {
  return client.query(
    `INSERT INTO service_invoice_payments(company_id, invoice_id, amount_cents, currency, method, idempotency_key,
                                          received_on, payment_reference, evidence_note, recorded_by)
     VALUES($1, $2, $3, 'AUD', $4, $5, DATE '2026-01-06', $5, 'Restore check receipt', 'restore-check')`,
    [companyId, invoiceId, amount, method, key]);
}

/**
 * One company's quote-to-payment history, written through the real guards and triggers as the owner role.
 * receipts lists amounts in cents; the invoice total is 16500.
 */
async function seedCompany(client, companyId, label, receipts) {
  const one = async (sql, params) => (await client.query(sql, params)).rows[0];
  await client.query('INSERT INTO companies(id, name) VALUES($1, $2)', [companyId, `Restore check ${label}`]);
  const user = await one(
    `INSERT INTO users(email, password, name) VALUES($1, 'not-a-real-hash', $2) RETURNING id`,
    [`restore-check-${label.toLowerCase()}@test.invalid`, `Cleaner ${label}`],
  );
  await client.query(`INSERT INTO user_company_memberships(user_id, company_id, role) VALUES($1, $2, 'owner')`, [user.id, companyId]);
  const customer = await one('INSERT INTO clients(company_id, name) VALUES($1, $2) RETURNING id', [companyId, `Customer ${label}`]);
  const job = await one(
    `INSERT INTO work_orders(company_id, client_id, title, status, total_cents, currency)
     VALUES($1, $2, 'End of lease clean', 'draft', 16500, 'AUD') RETURNING id`, [companyId, customer.id]);
  const quote = await one(
    `INSERT INTO estimates(company_id, client_id, currency, subtotal_cents, tax_cents, total_cents)
     VALUES($1, $2, 'AUD', 15000, 1500, 16500) RETURNING id`, [companyId, customer.id]);
  await client.query(`UPDATE estimates SET status = 'sent' WHERE id = $1`, [quote.id]);
  await client.query(`UPDATE estimates SET status = 'approved' WHERE id = $1`, [quote.id]);
  await client.query('UPDATE estimates SET work_order_id = $2 WHERE id = $1', [quote.id, job.id]);
  // Staff id is uuid on visits; the users id column is text holding a uuid.
  const visit = await one(
    `INSERT INTO visits(company_id, work_order_id, assigned_user_id, scheduled_start, scheduled_end)
     VALUES($1, $2, $3::uuid, '2026-01-05T09:00:00Z', '2026-01-05T12:00:00Z') RETURNING id`, [companyId, job.id, user.id]);
  await client.query(`UPDATE work_orders SET status = 'in_progress' WHERE id = $1`, [job.id]);
  await client.query(`UPDATE visits SET status = 'arrived' WHERE id = $1`, [visit.id]);
  await client.query(`UPDATE visits SET status = 'in_progress' WHERE id = $1`, [visit.id]);
  await client.query(`UPDATE visits SET status = 'completed', completed_at = now(), tech_notes = 'Bond clean finished' WHERE id = $1`, [visit.id]);
  await client.query(`UPDATE work_orders SET status = 'completed', completed_at = now() WHERE id = $1`, [job.id]);
  const invoice = await one(
    `INSERT INTO service_invoices(company_id, quote_id, work_order_id, client_id, currency, subtotal_cents, tax_cents, total_cents)
     VALUES($1, $2, $3, $4, 'AUD', 15000, 1500, 16500) RETURNING id`, [companyId, quote.id, job.id, customer.id]);
  await client.query(`UPDATE service_invoices SET status = 'sent', issued_at = now() WHERE id = $1`, [invoice.id]);
  // Receipts are written the way the API writes them: as desk_app, pinned to the company, with evidence (0079).
  await client.query('SET LOCAL ROLE desk_app');
  await client.query(`SELECT set_config('app.company_id', $1, true)`, [companyId]);
  for (const [i, amount] of receipts.entries()) await insertReceipt(client, companyId, invoice.id, amount, `restore-${label}-${i}`, i === 0 ? 'payid' : 'bank_transfer');
  await client.query(`SELECT set_config('app.company_id', '', true)`);
  await client.query('RESET ROLE');
  return { invoiceId: invoice.id, customerId: customer.id };
}

/** Invoices whose paid_cents differs from their receipt ledger. Empty on a consistent database. */
async function ledgerMismatches(client) {
  return (await client.query(
    `SELECT i.id, i.paid_cents, coalesce(sum(p.amount_cents), 0)::int AS ledger
       FROM service_invoices i LEFT JOIN service_invoice_payments p ON p.company_id = i.company_id AND p.invoice_id = i.id
      GROUP BY i.id, i.paid_cents HAVING i.paid_cents <> coalesce(sum(p.amount_cents), 0)`,
  )).rows;
}

/** What desk_app sees, in one transaction pinned to companyId (or to no company when companyId is null). */
async function seenAs(client, companyId) {
  await client.query('BEGIN');
  try {
    await client.query('SET LOCAL ROLE desk_app');
    if (companyId !== null) await client.query(`SELECT set_config('app.company_id', $1, true)`, [companyId]);
    const invoices = (await client.query('SELECT DISTINCT company_id::text AS c FROM service_invoices')).rows.map((r) => r.c).sort();
    const receipts = (await client.query('SELECT DISTINCT company_id::text AS c FROM service_invoice_payments')).rows.map((r) => r.c).sort();
    return { invoices, receipts };
  } finally {
    await client.query('ROLLBACK');
  }
}

async function main() {
  const fail = (message, code = 1) => {
    console.error(`BACKUP RESTORE CHECK FAILED: ${mask(message)}`);
    process.exitCode = code;
  };
  const suppliedUrl = process.env.RESTORE_PG_URL || '';
  if (process.env.RESTORE_PG_DISPOSABLE !== 'true' || !suppliedUrl) {
    fail('set RESTORE_PG_DISPOSABLE=true and RESTORE_PG_URL to a disposable server', 2);
    return;
  }
  let baseUrl;
  try {
    baseUrl = validateRestoreBaseUrl(suppliedUrl);
    validateRestoreEnvironment();
    validateRestoreCheckout();
  } catch (error) { return fail(error.message, 2); }
  const { default: pg } = await import('pg');
  const probe = new pg.Client({ connectionString: baseUrl });
  await probe.connect();
  const serverMajor = Math.floor(Number((await probe.query('SHOW server_version_num')).rows[0].server_version_num) / 10000);
  await probe.end();
  const tools = {};
  for (const tool of ['pg_dump', 'pg_restore']) {
    const path = clientTool(tool, serverMajor);
    const version = await run(path, ['--version']);
    if (version.code !== 0) return fail(`${tool} is not installed: ${version.out.trim()}`, 2);
    const clientMajor = majorOf(version.out);
    if (clientMajor !== serverMajor) {
      return fail(`${tool} is version ${clientMajor ?? 'unknown'} but the server is ${serverMajor}. A newer client writes settings an older `
        + `server refuses on restore. Install the client for ${serverMajor}, or set RESTORE_PG_BIN to its bin folder.`, 2);
    }
    tools[tool] = path;
    console.log(`using ${version.out.trim()} for server ${serverMajor}`);
  }
  const stamp = `${process.pid}_${Date.now().toString(36)}`;
  const names = { source: `restore_src_${stamp}`, target: `restore_dst_${stamp}` };
  for (const name of Object.values(names)) if (!SAFE_DB.test(name)) return fail(`unsafe scratch name ${name}`, 2);
  const urlFor = (name) => scratchRestoreUrl(baseUrl, name);
  const admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  const dir = mkdtempSync(join(tmpdir(), 'restore-check-'));
  const backup = join(dir, 'backup.dump');
  const clients = [];
  const open = async (name) => { const c = new pg.Client({ connectionString: urlFor(name) }); await c.connect(); clients.push(c); return c; };
  try {
    await admin.query(`DO $r$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'desk_app') THEN CREATE ROLE desk_app NOLOGIN; END IF;
    END $r$;`);
    await admin.query(`CREATE DATABASE ${names.source}`);
    await admin.query(`CREATE DATABASE ${names.target}`);
    console.log(`scratch databases ${names.source}, ${names.target} on the validated disposable endpoint`);

    const source = await open(names.source);
    await source.query(readFileSync(resolve(root, 'migrations/0000_damp_spectrum.sql'), 'utf8'));
    for (const pass of ['first', 'second']) {
      const result = await runMigrations(urlFor(names.source));
      if (result.code !== 0) return fail(`${pass} migration run failed:\n${result.out.slice(-2000)}`);
    }
    console.log('OK   chain built on the source database');

    await source.query('BEGIN');
    await seedCompany(source, COMPANY_A, 'A', [6000]);
    await seedCompany(source, COMPANY_B, 'B', [6000, 10500]);
    await source.query('COMMIT');
    const status = (await source.query(
      `SELECT company_id::text AS c, status, paid_cents FROM service_invoices WHERE company_id IN ($1, $2) ORDER BY company_id`,
      [COMPANY_A, COMPANY_B])).rows;
    if (JSON.stringify(status) !== JSON.stringify([{ c: COMPANY_A, status: 'partial', paid_cents: 6000 }, { c: COMPANY_B, status: 'paid', paid_cents: 16500 }])) {
      return fail(`seed did not reach the expected invoice states: ${JSON.stringify(status)}`);
    }
    console.log('OK   seeded two companies: A partly paid (1 receipt), B paid (2 receipts)');

    const beforeSchema = await fullCatalog(source);
    const beforeRows = await tableChecksums(source);
    const seeded = Object.values(beforeRows).filter((v) => !v.startsWith('0:')).length;
    console.log(`OK   source: ${beforeSchema.tables.length} tables, ${seeded} with rows`);

    const dump = await run(tools.pg_dump, dumpArgs(urlFor(names.source), backup));
    if (dump.code !== 0) return fail(`pg_dump failed:\n${dump.out.slice(-2000)}`);
    const list = await run(tools.pg_restore, ['--list', backup]);
    if (list.code !== 0) return fail(`pg_restore --list failed:\n${list.out.slice(-2000)}`);
    const restore = await run(tools.pg_restore, restoreArgs(urlFor(names.target), backup));
    if (restore.code !== 0) return fail(`pg_restore failed:\n${restore.out.slice(-2000)}`);
    console.log('OK   backed up and restored with the deploy.sh dump format');

    const target = await open(names.target);
    const schemaDiff = diffCatalog(beforeSchema, await fullCatalog(target));
    if (schemaDiff.length) return fail(`restored schema differs:\n${schemaDiff.slice(0, 50).join('\n')}`);
    const rowDiff = diffChecksums(beforeRows, await tableChecksums(target));
    if (rowDiff.length) return fail(`restored rows differ:\n${rowDiff.slice(0, 50).join('\n')}`);
    console.log('OK   restored schema and every table row match the source');

    const mismatched = await ledgerMismatches(target);
    if (mismatched.length) return fail(`restored invoices do not match their receipts: ${JSON.stringify(mismatched)}`);
    for (const [companyId, other] of [[COMPANY_A, COMPANY_B], [COMPANY_B, COMPANY_A]]) {
      const seen = await seenAs(target, companyId);
      if (JSON.stringify(seen) !== JSON.stringify({ invoices: [companyId], receipts: [companyId] })) {
        return fail(`desk_app pinned to one company saw ${JSON.stringify(seen)}; ${other} must stay hidden`);
      }
    }
    const nobody = await seenAs(target, null);
    if (nobody.invoices.length || nobody.receipts.length) return fail(`desk_app with no company saw ${JSON.stringify(nobody)}`);
    console.log('OK   restored ledger matches receipts; desk_app sees only its own company, and nothing without one');

    // The restored triggers still guard the ledger: a new receipt is applied, an edit is refused. Rolled back.
    await target.query('BEGIN');
    try {
      const invoiceA = (await target.query('SELECT id FROM service_invoices WHERE company_id = $1', [COMPANY_A])).rows[0].id;
      await target.query('SET LOCAL ROLE desk_app');
      await target.query(`SELECT set_config('app.company_id', $1, true)`, [COMPANY_A]);
      await insertReceipt(target, COMPANY_A, invoiceA, 500, 'restore-trigger-probe', 'cash');
      await target.query('RESET ROLE');
      const paid = (await target.query('SELECT paid_cents FROM service_invoices WHERE id = $1', [invoiceA])).rows[0].paid_cents;
      if (paid !== 6500) return fail(`payment trigger did not apply on the restored copy (paid_cents ${paid})`);
      await target.query('SAVEPOINT edit');
      const edit = await target.query(`UPDATE service_invoice_payments SET amount_cents = 1 WHERE company_id = $1`, [COMPANY_A])
        .then(() => null, (error) => error.message);
      if (!edit || !/append-only/.test(edit)) return fail(`receipt edit was not refused on the restored copy: ${edit ?? 'accepted'}`);
    } finally {
      await target.query('ROLLBACK');
    }
    console.log('OK   restored triggers apply a new receipt and refuse a receipt edit');

    const repeat = await runMigrations(urlFor(names.target));
    if (repeat.code !== 0) return fail(`migration run on the restored copy failed:\n${repeat.out.slice(-2000)}`);
    const repeatSchema = diffCatalog(beforeSchema, await fullCatalog(target));
    if (repeatSchema.length) return fail(`repeat run changed the restored schema:\n${repeatSchema.slice(0, 50).join('\n')}`);
    const afterRepeat = await tableChecksums(target);
    const repeatRows = diffChecksums(withoutRepeatLog(beforeRows), withoutRepeatLog(afterRepeat));
    if (repeatRows.length) return fail(`repeat run changed restored rows:\n${repeatRows.slice(0, 50).join('\n')}`);
    const logged = await repeatLogGrowth(target, beforeRows);
    if (logged.error) return fail(logged.error);
    console.log(`OK   repeat migration run on the restored copy changes no schema and no business row (${logged.added} empty 0039 archive log row(s) added, as on every run)`);
    console.log('BACKUP RESTORE CHECK PASSED');
  } finally {
    for (const c of clients) await c.end().catch(() => {});
    for (const name of Object.values(names)) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await admin.end();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`BACKUP RESTORE CHECK FAILED: ${mask(error.message)}`);
    process.exitCode = 1;
  });
}
