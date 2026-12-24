// Issue #700: down migrations are atomic, and the rollback floor is enforced and documented.
// Static checks only; the database check is scripts/check-rollback-floor.mjs in the boot-fresh-db CI job.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import {
  BELOW_FLOOR, ROLLBACK_FLOOR, RETAINED_SECURITY_DOWNS, diffCatalog, downFileFor, manifestFiles, rollbackOrder,
} from '../../scripts/check-rollback-floor.mjs';

const dir = new URL('../../migrations/', import.meta.url);
const read = (f) => readFileSync(new URL(f, dir), 'utf8');
const downs = readdirSync(dir).filter((f) => f.endsWith('.down.sql')).sort();

/** SQL with comment lines and blank lines removed. */
function statements(text) {
  return text.split('\n').filter((l) => l.trim() && !l.trimStart().startsWith('--')).join('\n').trim();
}

test('there are down files to check', () => {
  assert.ok(downs.length >= 36);
});

for (const file of downs) {
  test(`${file} runs as one transaction`, () => {
    const sql = statements(read(file));
    assert.match(sql, /^BEGIN;/i, 'first statement is BEGIN;');
    assert.match(sql, /COMMIT;$/i, 'last statement is COMMIT;');
    assert.equal(sql.match(/^\s*(BEGIN|COMMIT)\s*;/gim).length, 2, 'exactly one BEGIN; and one COMMIT;');
  });
}

test('the 0014 down checks for dependent tables before it drops anything', () => {
  const sql = statements(read('0014_workforce_tool_tables.down.sql'));
  const guard = sql.indexOf('DO $floor$');
  const firstDrop = sql.indexOf('DROP TABLE');
  assert.ok(guard > 0 && guard < firstDrop, 'guard comes before the first DROP');
  assert.match(sql, /RAISE EXCEPTION '0014 down refused, nothing was dropped/);
  assert.match(sql, /contype = 'f'/, 'checks foreign keys');
  assert.match(sql, /pg_rewrite/, 'checks views');
});

test('the 0014 guard covers exactly the tables the file drops', () => {
  const sql = read('0014_workforce_tool_tables.down.sql');
  const dropped = [...sql.matchAll(/DROP TABLE IF EXISTS (\w+);/g)].map((m) => m[1]).sort();
  const list = sql.slice(sql.indexOf('ARRAY['), sql.indexOf('];'));
  const owned = [...list.matchAll(/'(\w+)'/g)].map((m) => m[1]).sort();
  assert.equal(dropped.length, 39);
  assert.deepEqual(owned, dropped);
});

test('the floor and the migration below it are in the manifest, next to each other', () => {
  const files = manifestFiles();
  const at = files.indexOf(ROLLBACK_FLOOR);
  assert.ok(at > 0);
  assert.equal(files[at - 1], BELOW_FLOOR);
});

test('rollback order runs every down from the newest migration to the floor, newest first', () => {
  const files = manifestFiles();
  const order = rollbackOrder(files);
  assert.equal(order[0], downFileFor(files.at(-1)));
  assert.equal(order.at(-1), downFileFor(ROLLBACK_FLOOR));
  assert.ok(!order.includes(downFileFor(BELOW_FLOOR)));
  assert.ok(order.includes('0048_service_invoices.down.sql'));
});

test('rollback order skips migrations without a down file and refuses an unknown floor', () => {
  const files = ['a.sql', 'b.sql', 'c.sql', 'd.sql'];
  const has = (f) => f !== 'c.down.sql';
  assert.deepEqual(rollbackOrder(files, 'b.sql', has), ['d.down.sql', 'b.down.sql']);
  assert.throws(() => rollbackOrder(files, 'z.sql', has), /not in the manifest/);
});

test('catalog diff reports missing and extra items', () => {
  assert.deepEqual(diffCatalog({ tables: ['a', 'b'] }, { tables: ['a', 'b'] }), []);
  assert.deepEqual(diffCatalog({ tables: ['a', 'b'] }, { tables: ['b', 'c'] }), ['tables: missing a', 'tables: extra c']);
});

test('the floor is documented and the CI job runs the check', () => {
  const doc = readFileSync(new URL('../../docs/MIGRATION_ROLLBACK.md', import.meta.url), 'utf8');
  assert.match(doc, /lowest supported rollback point is 0015/);
  const ci = readFileSync(new URL('../../.github/workflows/pr-checks.yml', import.meta.url), 'utf8');
  assert.match(ci, /run: node scripts\/check-rollback-floor\.mjs/);
  assert.match(ci, /ROLLBACK_PG_DISPOSABLE: 'true'/);
});


test('0098 is the only declared retained security refusal and cannot silently weaken RLS', () => {
  const file = '0098_approvals_tenant_authority.down.sql';
  assert.deepEqual(RETAINED_SECURITY_DOWNS, { [file]: { code: '55000', message: 'Approval tenant authority must remain enforced during application rollback' } });
  assert.ok(rollbackOrder(manifestFiles()).includes(file));
  assert.match(statements(read(file)), /^BEGIN;\s*DO \$guard\$ BEGIN\s*RAISE EXCEPTION 'Approval tenant authority must remain enforced during application rollback' USING ERRCODE='55000';\s*END \$guard\$;\s*COMMIT;$/);
  const doc = readFileSync(new URL('../../docs/MIGRATION_ROLLBACK.md', import.meta.url), 'utf8');
  assert.match(doc, /0098[^\n]*refuses/);
  assert.match(doc, /Never skip the refusal in an actual rollback/);
});
