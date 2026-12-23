import test from 'node:test';
import assert from 'node:assert/strict';
import { mapCrmLead, importCrmLeads, CRM_IMPORT_SOURCE } from '../../server/connectors/leads/crm-lead-import.ts';
import { LEAD_SOURCES } from '../../server/connectors/leads/lead-intake.ts';
import { parseArgs } from '../../scripts/import-crm-leads.ts';

const A = '00000000-0000-4000-8000-00000000000a';
const row = (n, extra = {}) => ({ id: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'), first_name: 'Sam', last_name: 'Lee', phone: '+61 400 111 222', email: 'Sam@Example.com', company: null, ai_summary: 'Wants a bond clean', stage: 'hot', created_at: '2026-12-01T00:00:00Z', ...extra });

test('crm_import is a lead source, and a legacy row maps to a canonical lead keyed by its legacy id', () => {
  assert.ok(LEAD_SOURCES.includes(CRM_IMPORT_SOURCE));
  const mapped = mapCrmLead(row(1));
  assert.equal(mapped.ok, true);
  assert.deepEqual(mapped.lead, { source: 'crm_import', sourceRef: row(1).id, name: 'Sam Lee', email: 'sam@example.com', phone: '0400111222', message: 'Wants a bond clean. Old CRM stage: hot', receivedAt: '2026-12-01T00:00:00.000Z' });
});

test('names and messages fall back safely, and a row with no usable contact is skipped with a reason', () => {
  assert.equal(mapCrmLead(row(2, { first_name: null, last_name: null, company: 'Acme' })).lead.name, 'Acme');
  assert.equal(mapCrmLead(row(3, { first_name: null, last_name: null, email: null })).lead.name, '+61 400 111 222');
  assert.equal(mapCrmLead(row(4, { ai_summary: null, stage: 'new' })).lead.message, 'Imported from the old CRM list.');
  assert.equal(mapCrmLead(row(5, { created_at: 'not a date' }), new Date('2026-12-23T00:00:00Z')).lead.receivedAt, '2026-12-23T00:00:00.000Z');
  const bad = mapCrmLead(row(6, { phone: '12', email: null }));
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /phone/);
  assert.deepEqual(mapCrmLead({ ...row(7), id: 'nope' }), { ok: false, reason: 'invalid_id' });
});

function legacy(rows, unassigned = 0) {
  const seen = [];
  return { seen, async query(sql, params) { seen.push([sql, params]); return sql.includes('company_id IS NULL') ? { rows: [{ n: unassigned }] } : { rows }; } };
}

test('dry run reads only the named company and writes nothing', async () => {
  const db = legacy([row(1), row(6, { phone: '12', email: null })], 3);
  let saves = 0;
  const report = await importCrmLeads({ legacy: db, store: { async save() { saves++; } }, companyId: A, apply: false });
  assert.equal(saves, 0);
  assert.deepEqual({ ...report, skipped: report.skipped.length }, { companyId: A, apply: false, found: 2, created: 0, alreadyImported: 0, wouldCreate: 1, skipped: 1, unassignedCompanyCount: 3 });
  assert.deepEqual(db.seen[0][1], [A]);
  assert.match(db.seen[0][0], /WHERE company_id = \$1::uuid/);
});

test('apply saves through the Lead Inbox store and counts repeats as already imported', async () => {
  const stored = new Map();
  const store = { async save(companyId, lead) { assert.equal(companyId, A); const key = lead.source + ':' + lead.sourceRef; const created = !stored.has(key); stored.set(key, lead); return { leadId: key, created, customerLeadId: null }; } };
  const first = await importCrmLeads({ legacy: legacy([row(1), row(2)]), store, companyId: A, apply: true });
  assert.equal(first.created, 2);
  const second = await importCrmLeads({ legacy: legacy([row(1), row(2)]), store, companyId: A, apply: true });
  assert.equal(second.created, 0);
  assert.equal(second.alreadyImported, 2);
  await assert.rejects(importCrmLeads({ legacy: legacy([]), store, companyId: 'x', apply: true }), /company_id_invalid/);
});

test('the operator script defaults to a dry run and refuses unclear arguments', () => {
  assert.deepEqual(parseArgs(['--company', A.toUpperCase()]), { companyId: A, mode: 'dry-run' });
  assert.equal(parseArgs(['--company', A, '--apply']).mode, 'apply');
  assert.equal(parseArgs(['--company', A, '--undo']).mode, 'undo');
  assert.throws(() => parseArgs(['--company', A, '--apply', '--undo']), /not both/);
  assert.throws(() => parseArgs(['--apply']), /--company/);
});
