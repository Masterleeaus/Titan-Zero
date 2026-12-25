/**
 * Checks the tenancy inventory and the company_id draft against shared/schema.ts.
 * Pure text checks: no database, no network.
 *
 *   node --test tests/infrastructure/tenancy-inventory.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(root + rel, 'utf8');

const schema = read('shared/schema.ts');
const inventory = read('docs/TENANCY-INVENTORY.md');
const draft = read('migrations/archive/DRAFT_company_scope.sql');
const runner = read('scripts/run-safe-migration.mjs');

const extension = read('migrations/archive/DRAFT_company_scope_extension.sql');

const schemaTables = [...schema.matchAll(/pgTable\("(\w+)"/g)].map((m) => m[1]);

const CLASSES = new Set(['tenant', 'global', 'ambiguous', 'root']);
const rows = [...inventory.matchAll(/^\| (\d+) \| (\w+) \| (\w+) \| (.+?) \| (.*) \|$/gm)].map((m) => ({
  n: Number(m[1]),
  table: m[2],
  cls: m[3],
  parent: m[4],
}));
const tenantTables = rows.filter((r) => r.cls === 'tenant').map((r) => r.table);

// The three chatbot tables are tenant tables, but they are covered by migrations/DRAFT_chatbot.sql,
// which creates company_id NOT NULL from the start. They are new and empty, so they need no
// backfill and no STEP A/B/C/D work in the company-scope draft. Every other tenant table stays
// in the expected set below.
const CHATBOT_TABLES = ['chatbots', 'chatbot_conversations', 'chatbot_messages'];
const chatbotDraft = read('migrations/archive/DRAFT_chatbot.sql');

// A tenant table counts as covered if EITHER draft protects it (decision from Jason).
// DRAFT_company_scope_extension.sql protects the eight tables from DRAFT_chatbot.sql and the
// workforce drafts with row-level security. Those tables already carry company_id NOT NULL from
// their own drafts, so the original draft's STEP A/B/C/D expectations do not apply to them.
const extensionTables = [...extension
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n')
  .matchAll(/ALTER TABLE public\.(\w+) ENABLE ROW LEVEL SECURITY;/g)].map((m) => m[1]);
// Tenant tables created by migrations/0014_workforce_tool_tables.sql or 0015_company_quiet_hours.sql
// with company_id NOT NULL (or as the primary key, which implies NOT NULL). 0017 adds user_company_memberships (issue #130).
// Those migrations cover them directly: they are not in any archived draft, and they need no
// backfill because they are new. Only tables whose CREATE block has that column count.
const ownMigrations = ['migrations/0014_workforce_tool_tables.sql', 'migrations/0015_company_quiet_hours.sql', 'migrations/0017_user_company_memberships.sql', 'migrations/0046_business_services.sql', 'migrations/0048_service_invoices.sql', 'migrations/0064_job_cost_assessments.sql', 'migrations/0068_workforce_competency.sql']
  .map((rel) => read(rel))
  .join('\n');
const ownMigrationTables = [...ownMigrations.matchAll(/CREATE TABLE IF NOT EXISTS (?:public\.)?(\w+) \(([\s\S]*?)\n\);/g)]
  .filter((m) => /^\s*company_id\s+uuid\s+(?:NOT NULL|PRIMARY KEY)\b/m.test(m[2]))
  .map((m) => m[1])
  .filter((t) => tenantTables.includes(t));
// Verify the new catalogue's active migration, not merely its inventory label.
test('business_services has active migration and restricted tenant RLS', () => {
  const sql = read('migrations/0046_business_services.sql');
  assert.match(runner, /file: '0046_business_services\.sql', required: true/);
  assert.ok(ownMigrationTables.includes('business_services'));
  assert.match(sql, /ALTER TABLE public\.business_services ENABLE ROW LEVEL SECURITY;/);
  assert.match(sql, /CREATE POLICY business_services_tenant_boundary ON public\.business_services FOR ALL TO desk_app/);
  assert.match(sql, /USING \(company_id = nullif\(current_setting\('app\.company_id',true\),''\)::uuid\)/);
  assert.match(sql, /WITH CHECK \(company_id = nullif\(current_setting\('app\.company_id',true\),''\)::uuid\)/);
  assert.match(sql, /REVOKE DELETE, TRUNCATE ON public\.business_services FROM desk_app;/);
});
test('service invoices and payment receipts have active tenant migration coverage', () => {
  const sql = read('migrations/0048_service_invoices.sql');
  assert.match(runner, /file: '0048_service_invoices\.sql', required: true/);
  for (const table of ['service_invoices','service_invoice_payments']) {
    assert.ok(ownMigrationTables.includes(table), table + ' must declare a non-null tenant key');
  }
  assert.match(sql, /FOREACH t IN ARRAY ARRAY\['service_invoices','service_invoice_payments'\]/);
  assert.match(sql, /ALTER TABLE public\.%I ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /CREATE POLICY %I ON public\.%I FOR ALL TO desk_app USING/);
  assert.match(sql, /company_id=nullif\(current_setting\(''app\.company_id'',true\),''''\)::uuid\)/);
  assert.match(sql, /REVOKE ALL ON public\.%I FROM PUBLIC,desk_app/);
  assert.match(sql, /GRANT SELECT,INSERT ON public\.%I TO desk_app/);
  assert.match(sql, /GRANT UPDATE ON public\.service_invoices TO desk_app/);
  assert.match(sql, /BEFORE UPDATE OR DELETE ON public\.service_invoice_payments/);
  assert.match(sql, /BEFORE TRUNCATE ON public\.service_invoice_payments/);
});
test('direct payment instructions are versioned, tenant scoped and pinned to invoices', () => {
  const sql = read('migrations/0078_service_payment_methods.sql');
  const down = read('migrations/0078_service_payment_methods.down.sql');
  const journal = read('migrations/meta/_journal.json');
  assert.match(runner, /file: '0078_service_payment_methods\.sql', required: true/);
  assert.match(journal, /"tag": "0078_service_payment_methods"/);
  for (const table of ['service_payment_method_versions','service_payment_method_current','service_invoice_payment_instructions']) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table} \\(`));
    assert.match(sql, new RegExp(`CREATE POLICY %I ON public\\.%I FOR ALL TO desk_app USING`));
  }
  assert.match(sql, /FOREIGN KEY\(company_id,invoice_id\)[\s\S]*REFERENCES public\.service_invoices\(company_id,id\)/);
  assert.match(sql, /business_actor_role\(p_company,p_actor\) IS DISTINCT FROM 'owner'/);
  assert.match(sql, /business\.payment_method\.replace/);
  assert.match(sql, /service_invoice_payment_instructions_immutable/);
  assert.match(sql, /service_payment_method_version_immutable/);
  assert.match(down, /0078 down refused, nothing was dropped/);
  assert.match(read('docs/TENANCY-INVENTORY.md'), /Direct customer payment instructions \(#1115\)/);
});
test('customer invoice links are tenant scoped, hashed and revocable only (#1115)', () => {
  const sql = read('migrations/0092_service_invoice_share_links.sql');
  const down = read('migrations/0092_service_invoice_share_links.down.sql');
  const journal = read('migrations/meta/_journal.json');
  assert.match(runner, /file: '0092_service_invoice_share_links\.sql', required: true/);
  assert.match(journal, /"tag":"0092_service_invoice_share_links"/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.service_invoice_share_links \(/);
  assert.match(sql, /token_hash text NOT NULL UNIQUE CHECK \(token_hash ~ '\^\[0-9a-f\]\{64\}\$'\)/);
  assert.match(sql, /FOREIGN KEY \(company_id, invoice_id\) REFERENCES public\.service_invoices\(company_id, id\)/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /CREATE POLICY service_invoice_share_links_tenant_boundary ON public\.service_invoice_share_links FOR ALL TO desk_app/);
  assert.match(sql, /GRANT UPDATE \(revoked_at, revoked_by\) ON public\.service_invoice_share_links TO desk_app/);
  // The only definer function is the existing audit allowlist; link reads stay under RLS.
  assert.equal((sql.match(/SECURITY DEFINER/g) ?? []).length, 1);
  assert.match(sql, /guard_service_invoice_share_link\(\) RETURNS trigger LANGUAGE plpgsql AS/);
  assert.match(sql, /WHEN 'business\.invoice\.share' THEN 'service_invoice_share_link'/);
  assert.match(down, /0092 down refused, nothing was dropped/);
  assert.match(read('docs/TENANCY-INVENTORY.md'), /Customer invoice links \(#1115\)/);
});
test('receipt reversals are tenant scoped, append-only and the only way a balance goes down (#1115)', () => {
  const sql = read('migrations/0097_service_invoice_payment_reversals.sql');
  const down = read('migrations/0097_service_invoice_payment_reversals.down.sql');
  const journal = read('migrations/meta/_journal.json');
  assert.match(runner, /file: '0097_service_invoice_payment_reversals\.sql', required: true/);
  assert.match(journal, /"tag":"0097_service_invoice_payment_reversals"/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.service_invoice_payment_reversals \(/);
  assert.match(sql, /UNIQUE \(company_id,payment_id\)/);
  assert.match(sql, /REFERENCES public\.service_invoice_payments\(company_id,invoice_id,id\) ON DELETE RESTRICT/);
  assert.match(sql, /CREATE POLICY service_invoice_payment_reversals_tenant_boundary ON public\.service_invoice_payment_reversals FOR ALL TO desk_app/);
  assert.match(sql, /GRANT SELECT,INSERT ON public\.service_invoice_payment_reversals TO desk_app/);
  assert.doesNotMatch(sql, /GRANT [^;]*(UPDATE|DELETE)[^;]*service_invoice_payment_reversals/);
  assert.match(sql, /Receipt reversals are append-only/);
  assert.match(sql, /Receipt reversal company scope required/);
  // The guard now checks receipts minus reversals; the only definer function stays the audit allowlist.
  assert.match(sql, /-COALESCE\(\(SELECT sum\(r\.amount_cents\) FROM public\.service_invoice_payment_reversals r/);
  assert.equal((sql.match(/SECURITY DEFINER/g) ?? []).length, 1);
  assert.match(sql, /WHEN 'business\.payment\.reverse' THEN 'service_invoice_payment_reversal'/);
  assert.match(down, /0097 down refused, nothing was dropped: receipt reversals exist/);
  assert.match(read('docs/TENANCY-INVENTORY.md'), /Receipt reversals \(#1115\)/);
});
test('staff recorded receipt evidence is tenant pinned and irreversible once written', () => {
  const sql = read('migrations/0079_service_invoice_payment_evidence.sql');
  const down = read('migrations/0079_service_invoice_payment_evidence.down.sql');
  const journal = read('migrations/meta/_journal.json');
  assert.match(runner, /file: '0079_service_invoice_payment_evidence\.sql', required: true/);
  assert.match(journal, /"tag": "0079_service_invoice_payment_evidence"/);
  for (const column of ['received_on date', 'payment_reference text', 'evidence_note text', 'recorded_by text']) assert.ok(sql.includes(column));
  assert.match(sql, /current_setting\('app\.company_id',true\)/);
  assert.match(sql, /Verified payment receipt evidence required/);
  assert.match(sql, /BEFORE INSERT ON public\.service_invoice_payments/);
  assert.match(down, /0079 down refused, nothing was dropped: receipt evidence exists/);
  assert.match(down, /ACCESS EXCLUSIVE MODE/);
});
test('owner-activated attendance, site history, asset and fleet migrations are registered and tenant fenced', () => {
  const journal = read('migrations/meta/_journal.json');
  for (const tag of ['0080_staff_attendance', '0081_site_history', '0082_business_assets_fleet']) {
    assert.match(runner, new RegExp(`file: '${tag}\\.sql', required: true`));
    assert.match(journal, new RegExp(`"tag": "${tag}"`));
    read(`migrations/${tag}.down.sql`);
  }
  const attendance = read('migrations/0080_staff_attendance.sql');
  assert.match(attendance, /ARRAY\['staff_attendance_sessions','staff_attendance_events'\]/);
  assert.match(attendance, /ENABLE ROW LEVEL SECURITY/);
  assert.match(attendance, /Attendance events are append-only/);
  const site = read('migrations/0081_site_history.sql');
  assert.match(site, /AS RESTRICTIVE TO desk_app/);
  const assets = read('migrations/0082_business_assets_fleet.sql');
  for (const table of ['business_assets','business_vehicle_fuel','business_vehicle_service','business_vehicle_schedules','business_vehicle_renewals']) {
    assert.match(assets, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table} \\(`));
  }
  assert.match(assets, /ALTER TABLE public\.business_assets FORCE ROW LEVEL SECURITY;/);
  for (const action of ['business.asset.register','business.asset.condition','business.fleet.fuel.record','business.fleet.service.record']) {
    assert.ok(assets.includes(`WHEN '${action}'`), action);
  }
  assert.ok(assets.includes("WHEN 'business.payment.record' THEN 'service_invoice_payment'"), 'keeps the 0068 allowlist');
  assert.match(read('migrations/0082_business_assets_fleet.down.sql'), /0082 down refused, nothing was dropped/);
  assert.match(read('server/routes.ts'), /registerAssetRegisterRoutes\(app\);\n {2}registerFleetRoutes\(app\);/);
  assert.match(read('docs/TENANCY-INVENTORY.md'), /Staff attendance, site history, assets and fleet/);
});
test('job cost assessments have active restricted tenant migration coverage', () => {
  const sql = read('migrations/0064_job_cost_assessments.sql');
  assert.match(runner, /file: '0064_job_cost_assessments\.sql', required: true/);
  assert.ok(ownMigrationTables.includes('job_cost_assessments'));
  assert.match(sql, /FOREIGN KEY\(company_id,work_order_id\) REFERENCES public\.work_orders\(company_id,id\)/);
  assert.match(sql, /ALTER TABLE public\.job_cost_assessments ENABLE ROW LEVEL SECURITY;/);
  assert.match(sql, /CREATE POLICY job_cost_assessments_tenant_boundary ON public\.job_cost_assessments FOR ALL TO desk_app/);
  assert.match(sql, /USING\(company_id=nullif\(current_setting\('app\.company_id',true\),''\)::uuid\)/);
  assert.match(sql, /WITH CHECK\(company_id=nullif\(current_setting\('app\.company_id',true\),''\)::uuid\)/);
  assert.match(sql, /REVOKE ALL ON public\.job_cost_assessments FROM PUBLIC,desk_app/);
  assert.match(sql, /GRANT SELECT,INSERT,UPDATE ON public\.job_cost_assessments TO desk_app/);
});
// Tenant tables that only the original draft must cover (STEP A/B/C/D).
const companyScopeTenantTables = tenantTables.filter((t) => !extensionTables.includes(t) && !ownMigrationTables.includes(t));

/** Lines of SQL that are not comments, so commented-out statements do not count. */
const liveSql = draft
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n');

/** Live SQL between two step markers (markers are comments, so they are read from the raw draft). */
function liveSection(startMarker, endMarker) {
  const start = draft.indexOf(startMarker);
  const end = endMarker ? draft.indexOf(endMarker, start + 1) : draft.length;
  assert.ok(start >= 0, `missing marker ${startMarker}`);
  return draft
    .slice(start, end)
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
}

/** Table names from every statement that matches the pattern in the live SQL. */
function tablesMatching(pattern) {
  return [...liveSql.matchAll(pattern)].map((m) => m[1]);
}

test('schema.ts declares 138 tables, all unique', () => {
  assert.equal(schemaTables.length, 138);
  assert.equal(new Set(schemaTables).size, 138);
});

test('inventory has exactly one row per schema table, with a valid class', () => {
  const names = rows.map((r) => r.table);
  assert.equal(rows.length, 138, `expected 138 rows, got ${rows.length}`);
  assert.equal(new Set(names).size, names.length, 'duplicate table row');
  assert.deepEqual([...names].sort(), [...schemaTables].sort(), 'inventory and schema.ts differ');
  for (const r of rows) {
    assert.ok(CLASSES.has(r.cls), `${r.table} has unknown class ${r.cls}`);
  }
});

test('row numbers run 1..138 in schema order', () => {
  assert.deepEqual(
    rows.map((r) => r.n),
    Array.from({ length: 138 }, (_, i) => i + 1),
  );
  assert.deepEqual(rows.map((r) => r.table), schemaTables);
});

test('each tenant row names a parent; global and ambiguous rows do not get one', () => {
  for (const r of rows) {
    if (r.cls === 'tenant') {
      assert.notEqual(r.parent, '-', `${r.table} is tenant but has no backfill parent`);
    } else {
      assert.equal(r.parent, '-', `${r.table} is ${r.cls} but names a parent`);
    }
  }
});

test('the counts section matches the rows', () => {
  const count = (c) => rows.filter((r) => r.cls === c).length;
  assert.match(inventory, new RegExp(`- tenant: ${count('tenant')}\\n`));
  assert.match(inventory, new RegExp(`- global: ${count('global')}\\n`));
  assert.match(inventory, new RegExp(`- ambiguous: ${count('ambiguous')}\\n`));
  assert.match(inventory, new RegExp(`- root: ${count('root')} \\(companies\\)\\n`));
  assert.equal(count('tenant') + count('global') + count('ambiguous') + count('root'), 138);
  assert.match(inventory, /- total: 138\n/);
});

test('draft adds company_id to exactly the tenant tables, all in STEP A', () => {
  const stepA = liveSection('-- ==== STEP A', '-- ==== STEP B');
  const added = [...stepA.matchAll(/ALTER TABLE public\.(\w+) ADD COLUMN IF NOT EXISTS company_id uuid NULL;/g)].map((m) => m[1]);
  assert.deepEqual([...added].sort(), [...companyScopeTenantTables].sort());
  assert.equal(new Set(added).size, added.length, 'duplicate ADD COLUMN');
  // No ADD COLUMN for company_id appears outside STEP A (users is commented out as BLOCKED).
  assert.equal(tablesMatching(/ALTER TABLE public\.(\w+) ADD COLUMN IF NOT EXISTS company_id/g).length, added.length);
  // Combined set: STEP A, the extension and migration 0014 cover every tenant table, with no overlap.
  assert.deepEqual([...added, ...extensionTables, ...ownMigrationTables].sort(), [...tenantTables].sort(), 'drafts and 0014 do not cover every tenant table');
  assert.equal(added.filter((t) => extensionTables.includes(t)).length, 0, 'table covered by both drafts');
});

test('every tenant table gets a backfill UPDATE, an FK in STEP C and NOT NULL only in STEP D', () => {
  const stepB = liveSection('-- ==== STEP B', '-- ==== STEP C');
  const stepC = liveSection('-- ==== STEP C', '-- ==== STEP D');
  const stepD = liveSection('-- ==== STEP D');

  const backfilled = new Set([...stepB.matchAll(/UPDATE public\.(\w+) AS t SET company_id/g)].map((m) => m[1]));
  const fks = tablesMatching(/ALTER TABLE public\.(\w+) ADD CONSTRAINT \w+ FOREIGN KEY/g);
  const notNull = tablesMatching(/ALTER TABLE public\.(\w+) ALTER COLUMN company_id SET NOT NULL/g);

  assert.deepEqual([...backfilled].sort(), [...companyScopeTenantTables].sort(), 'backfill set differs from tenant set');
  assert.deepEqual([...fks].sort(), [...companyScopeTenantTables].sort(), 'FK set differs from tenant set');
  assert.deepEqual([...notNull].sort(), [...companyScopeTenantTables].sort(), 'NOT NULL set differs from tenant set');
  // Combined set: backfill from the original draft, RLS from the extension, and 0014 (no backfill needed) cover every tenant table.
  assert.deepEqual([...backfilled, ...extensionTables, ...ownMigrationTables].sort(), [...tenantTables].sort(), 'drafts and 0014 do not cover every tenant table');
  for (const t of extensionTables) {
    assert.match(extension, new RegExp(`ALTER TABLE public\\.${t} FORCE ROW LEVEL SECURITY;`), `${t} lacks FORCE ROW LEVEL SECURITY in the extension`);
  }

  assert.match(stepC, /NOT VALID;/);
  assert.equal(
    tablesMatching(/ALTER TABLE public\.(\w+) VALIDATE CONSTRAINT/g).length,
    companyScopeTenantTables.length,
  );
  // NOT NULL statements sit only in STEP D; the STEP B/C sections must not contain them.
  assert.equal(stepB.includes('SET NOT NULL'), false);
  assert.equal(stepC.includes('SET NOT NULL'), false);
  assert.equal(stepD.match(/SET NOT NULL/g).length, companyScopeTenantTables.length);
});

test('DRAFT_chatbot.sql creates all three chatbot tables with company_id NOT NULL', () => {
  const creates = [...chatbotDraft.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\);/g)];
  for (const table of CHATBOT_TABLES) {
    const block = creates.find((m) => m[1] === table);
    assert.ok(block, `DRAFT_chatbot.sql does not create ${table}`);
    assert.match(block[2], /^\s*company_id\s+uuid\s+NOT NULL\b/m, `${table} lacks company_id uuid NOT NULL`);
  }
});

test('every extension table already carries company_id NOT NULL in its own draft', () => {
  const ownDrafts = [chatbotDraft, ...readdirSync(root + 'migrations/archive')
    .filter((f) => /^DRAFT_workforce_.*\.sql$/.test(f))
    .map((f) => read('migrations/archive/' + f))].join('\n');
  for (const t of extensionTables) {
    const block = [...ownDrafts.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\);/g)].find((m) => m[1] === t);
    assert.ok(block, `no own draft creates ${t}`);
    assert.match(block[2], /^\s*company_id\s+uuid\s+NOT NULL\b/m, `${t} lacks company_id uuid NOT NULL in its own draft`);
  }
});

test('tables covered by no draft or migration are exactly the non-tenant rows (no tenant table is unprotected)', () => {
  // Taken from the draft statements themselves, not from the derived lists above.
  const addedInDraft = tablesMatching(/ALTER TABLE public\.(\w+) ADD COLUMN IF NOT EXISTS company_id/g);
  const backfilledInDraft = tablesMatching(/UPDATE public\.(\w+) AS t SET company_id/g);
  const covered = new Set([...addedInDraft, ...backfilledInDraft, ...extensionTables, ...ownMigrationTables, 'companies']);
  const uncovered = schemaTables.filter((t) => !covered.has(t)).sort();
  const expected = rows.filter((r) => r.cls !== 'tenant' && r.table !== 'companies').map((r) => r.table).sort();
  assert.deepEqual(uncovered, expected, 'a tenant table is covered by no draft');
});

test('backfill never runs for global or ambiguous tables', () => {
  const nonTenant = new Set(rows.filter((r) => r.cls !== 'tenant').map((r) => r.table));
  const touched = [
    ...tablesMatching(/UPDATE public\.(\w+) AS t SET company_id/g),
    ...tablesMatching(/ALTER TABLE public\.(\w+) (?:ADD|ALTER|VALIDATE)/g),
  ];
  for (const t of touched) {
    assert.equal(nonTenant.has(t), false, `${t} is not tenant but the draft changes it`);
  }
});

test('STEP order is A, B, C, D, and the guard sits above section 1', () => {
  const idx = (s) => draft.indexOf(s);
  const guard = idx("DO $$ BEGIN RAISE EXCEPTION 'DRAFT_company_scope.sql must not be executed");
  const sec1 = idx('-- 1. Restricted application role');
  assert.ok(guard > 0 && guard < sec1, 'guard must come before section 1');
  const order = ['-- ==== STEP A', '-- ==== STEP B', '-- ==== STEP C', '-- ==== STEP D'].map(idx);
  for (const p of order) assert.ok(p > 0, 'missing step marker');
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});

test('the draft is not wired into the migration runner', () => {
  assert.equal(runner.includes('DRAFT_company_scope'), false);
});

// Issue #250: every table created at runtime by code outside shared/schema.ts must be named in the
// inventory, so none is left unaccounted for. Names are read from the CREATE statements themselves.
const RUNTIME_TABLE_SOURCES = [
  'server/seed-all.ts',
  'server/routes/user-sip-gateways.routes.ts',
  'server/services/system-update-service.ts',
  'server/demo-mode/index.ts',
  'server/routes/plugin-installer.ts',
  'server/plugins/loader.ts',
];
test('every runtime-created table is named in the inventory (#250)', () => {
  const runtimeTables = new Set();
  for (const rel of RUNTIME_TABLE_SOURCES) {
    for (const m of read(rel).matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)) runtimeTables.add(m[1]);
  }
  assert.ok(runtimeTables.size >= 20, 'expected to find the runtime tables, found ' + runtimeTables.size);
  const unaccounted = [...runtimeTables].filter((t) => !inventory.includes('`' + t + '`'));
  assert.deepEqual(unaccounted, []);
});

test('workforce competency tables have active restricted tenant migration coverage', () => {
  const sql = read('migrations/0068_workforce_competency.sql');
  assert.match(runner, /file: '0068_workforce_competency\.sql', required: true/);
  for (const table of ['workforce_job_requirements', 'workforce_staff_credentials']) {
    assert.ok(ownMigrationTables.includes(table), table + ' must declare a non-null tenant key');
  }
  assert.match(sql, /FOREACH t IN ARRAY ARRAY\['workforce_job_requirements','workforce_staff_credentials'\]/);
  assert.match(sql, /ALTER TABLE public\.%I ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /CREATE POLICY %I ON public\.%I FOR ALL TO desk_app/);
  assert.match(sql, /company_id=nullif\(current_setting\(''app\.company_id'',true\),''''\)::uuid\)/);
  assert.match(sql, /REVOKE ALL ON public\.%I FROM PUBLIC,desk_app/);
  assert.match(sql, /GRANT SELECT,INSERT,UPDATE ON public\.%I TO desk_app/);
});

test('API v1 customer creation receipt migration is tenant-scoped and cannot erase existing receipts', () => {
  const sql=read('migrations/0099_api_v1_customer_idempotency_receipts.sql');
  const down=read('migrations/0099_api_v1_customer_idempotency_receipts.down.sql');
  assert.match(runner,/file: '0099_api_v1_customer_idempotency_receipts\.sql', required: true/);
  assert.match(read('migrations/meta/_journal.json'),/"tag":"0099_api_v1_customer_idempotency_receipts"/);
  assert.match(sql,/PRIMARY KEY \(company_id, resource_type, idempotency_key\)/);
  assert.match(sql,/FORCE ROW LEVEL SECURITY/);
  assert.match(sql,/REVOKE ALL ON public\.api_v1_customer_creation_receipts FROM PUBLIC, desk_app/);
  assert.match(sql,/GRANT SELECT, INSERT ON public\.api_v1_customer_creation_receipts TO desk_app/);
  assert.match(sql,/FOR SELECT TO desk_app[\s\S]*current_setting/);
  assert.match(sql,/FOR INSERT TO desk_app[\s\S]*current_setting/);
  assert.match(sql,/Unexpected broad desk_app API customer receipt privileges/);
  assert.match(down,/ACCESS EXCLUSIVE MODE[\s\S]*down refused, nothing was dropped/);
  assert.match(read('docs/TENANCY-INVENTORY.md'),/API v1 customer creation receipts \(#1407\)/);
});

test('API v1 visit creation receipt migration is tenant-scoped, immutable to desk_app and retained on deletion', () => {
  const sql=read('migrations/0100_api_v1_visit_creation_receipts.sql');
  const down=read('migrations/0100_api_v1_visit_creation_receipts.down.sql');
  assert.match(runner,/file: '0100_api_v1_visit_creation_receipts\.sql', required: true/);
  assert.match(read('migrations/meta/_journal.json'),/"idx":97[^\n]*"tag":"0100_api_v1_visit_creation_receipts"/);
  assert.match(sql,/PRIMARY KEY\(company_id,idempotency_key\)/);
  assert.match(sql,/UNIQUE\(company_id,visit_id\)/);
  assert.match(sql,/company_id uuid NOT NULL REFERENCES public\.companies\(id\) ON DELETE CASCADE/);
  assert.doesNotMatch(sql,/REFERENCES public\.(?:visits|work_orders)/);
  assert.match(sql,/request_hash text NOT NULL CHECK\(request_hash ~ '\^\[0-9a-f\]\{64\}\$'\)/);
  assert.match(sql,/FORCE ROW LEVEL SECURITY/);
  assert.match(sql,/REVOKE ALL ON public\.api_v1_visit_creation_receipts FROM PUBLIC,desk_app/);
  assert.match(sql,/GRANT SELECT,INSERT ON public\.api_v1_visit_creation_receipts TO desk_app/);
  assert.match(sql,/FOR SELECT TO desk_app[\s\S]*current_setting/);
  assert.match(sql,/FOR INSERT TO desk_app[\s\S]*current_setting/);
  assert.match(sql,/Unexpected broad desk_app API visit receipt privileges/);
  assert.match(down,/ACCESS EXCLUSIVE MODE[\s\S]*down refused: creation receipts exist/);
  assert.match(read('docs/TENANCY-INVENTORY.md'),/API v1 visit creation receipts \(#1407\/#1424\)/);
});

test('native custody and fleet configuration register after 0100 with narrow grants and retained evidence', () => {
  const sql=read('migrations/0101_asset_fleet_native_integration.sql');
  const down=read('migrations/0101_asset_fleet_native_integration.down.sql');
  assert.match(runner,/file: '0101_asset_fleet_native_integration\.sql', required: true/);
  assert.match(read('migrations/meta/_journal.json'),/"idx":98[^\n]*"tag":"0101_asset_fleet_native_integration"/);
  assert.match(sql,/rolname='desk_app' AND NOT rolsuper AND NOT rolbypassrls/);
  assert.match(sql,/ALTER TABLE public\.business_asset_custody FORCE ROW LEVEL SECURITY/);
  assert.match(sql,/FOREIGN KEY\(company_id,asset_id\) REFERENCES public\.business_assets\(company_id,id\)/);
  assert.match(sql,/FOREIGN KEY\(company_id,work_order_id\) REFERENCES public\.work_orders\(company_id,id\)/);
  assert.match(sql,/FOREIGN KEY\(company_id,visit_id\) REFERENCES public\.visits\(company_id,id\)/);
  assert.match(sql,/GRANT INSERT\(company_id,id,asset_id,work_order_id,visit_id,issue_version\)/);
  assert.match(sql,/GRANT UPDATE\(return_command_id,return_version,return_condition,returned_at\)/);
  assert.match(sql,/Unexpected broad desk_app asset configuration privileges/);
  assert.match(sql,/pg_catalog\.pg_attribute/);
  for(const privilege of ['INSERT','UPDATE','REFERENCES','SELECT WITH GRANT OPTION','INSERT WITH GRANT OPTION','UPDATE WITH GRANT OPTION','REFERENCES WITH GRANT OPTION'])
    assert.ok(sql.includes(`has_column_privilege('desk_app',qualified,col,'${privilege}')`),privilege);
  assert.match(sql,/Unexpected desk_app asset configuration column privileges/);
  assert.match(sql,/Existing equipment assignments require reconciliation/);
  assert.match(down,/ACCESS EXCLUSIVE MODE[\s\S]*records or audit evidence exist/);
  const actions=text=>Array.from(text.slice(text.indexOf('CREATE OR REPLACE FUNCTION public.business_append_audit')).matchAll(/WHEN '[^']+' THEN '[^']+'/g),m=>m[0]);
  const prior=actions(read('migrations/0097_service_invoice_payment_reversals.sql'));
  assert.deepEqual(actions(down),prior,'down restores the exact prior audit allowlist');
  assert.equal(actions(sql).length,prior.length+4);
  for(const action of prior)assert.ok(actions(sql).includes(action),action);
  assert.match(read('docs/TENANCY-INVENTORY.md'),/Native equipment custody and maintenance configuration \(#1153\/#1154\)/);
});
