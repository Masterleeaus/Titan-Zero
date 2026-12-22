// Pure helpers of scripts/check-backup-restore.mjs (#254). The database steps run in the boot CI job.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  REPEAT_LOG_TABLE,
  clientTool,
  diffChecksums,
  dumpArgs,
  majorOf,
  normaliseExpression,
  quoteTable,
  restoreArgs,
  withoutRepeatLog,
} from '../../scripts/check-backup-restore.mjs';

test('a reloaded CHECK constraint prints differently but normalises to the same text', () => {
  const stored = "approval_rules approval_rules_scope_check CHECK (((scope)::text = ANY ((ARRAY['global'::character varying, 'per_tool'::character varying])::text[])))";
  const reloaded = "approval_rules approval_rules_scope_check CHECK (((scope)::text = ANY (ARRAY[('global'::character varying)::text, ('per_tool'::character varying)::text])))";
  assert.equal(normaliseExpression(stored), normaliseExpression(reloaded));
  const nested = 'CHECK ((((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 200)) AND (name !~ \'x\'::text)))';
  const flat = 'CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 200) AND (name !~ \'x\'::text)))';
  assert.equal(normaliseExpression(nested), normaliseExpression(flat));
});

test('normalising keeps every literal, operator and column, so a real change still differs', () => {
  const base = "CHECK (((scope)::text = ANY ((ARRAY['global'::character varying])::text[])))";
  assert.notEqual(normaliseExpression(base), normaliseExpression(base.replace("'global'", "'local'")));
  assert.notEqual(normaliseExpression('CHECK ((a >= 1))'), normaliseExpression('CHECK ((a > 1))'));
  assert.notEqual(normaliseExpression('CHECK ((a >= 1))'), normaliseExpression('CHECK ((b >= 1))'));
});

test('checksum differences name each changed, missing or extra table', () => {
  assert.deepEqual(diffChecksums({ a: '1:x', b: '2:y' }, { a: '1:x', b: '2:y' }), []);
  assert.deepEqual(diffChecksums({ a: '1:x', b: '2:y' }, { a: '0:', c: '1:z' }), [
    'a: rows 1 -> 0, checksum changed',
    'b: missing after',
    'c: extra after',
  ]);
  // Same count, different contents still fails.
  assert.deepEqual(diffChecksums({ a: '1:x' }, { a: '1:y' }), ['a: rows 1 -> 1, checksum changed']);
});

test('only the 0039 archive log is set aside for the repeat-run comparison', () => {
  const sums = { [REPEAT_LOG_TABLE]: '3:q', service_invoice_payments: '3:r' };
  assert.deepEqual(withoutRepeatLog(sums), { service_invoice_payments: '3:r' });
  assert.equal(REPEAT_LOG_TABLE, 'central_signin_archive_runs');
});

test('table names are quoted, and anything that is not a plain identifier is refused', () => {
  assert.equal(quoteTable('service_invoices'), 'public."service_invoices"');
  for (const bad of ['a"b', 'a b', 'x;drop', '', null]) assert.throws(() => quoteTable(bad));
});

test('the backup uses the same pg_dump format as deploy.sh, and the restore stops on the first error', () => {
  const deploy = readFileSync(new URL('../../deploy.sh', import.meta.url), 'utf8');
  const line = deploy.split('\n').find((l) => /\bpg_dump\b/.test(l) && l.includes('--file='));
  assert.ok(line, 'deploy.sh has a pg_dump command');
  const dump = dumpArgs('postgres://u@h/db', '/tmp/x.dump');
  for (const flag of ['--format=custom', '--no-owner']) {
    assert.ok(line.includes(flag), `deploy.sh uses ${flag}`);
    assert.ok(dump.includes(flag), `the check uses ${flag}`);
  }
  assert.deepEqual(restoreArgs('postgres://u@h/db2', '/tmp/x.dump').slice(0, 3), ['--no-owner', '--single-transaction', '--exit-on-error']);
  // The URL only ever travels inside --dbname, never as a bare argument that could be logged.
  assert.ok(!dump.includes('postgres://u@h/db'));
});

test('the client tools are picked for the server major version', () => {
  assert.equal(majorOf('pg_dump (PostgreSQL) 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)'), 16);
  assert.equal(majorOf('pg_restore (PostgreSQL) 18.7 (Ubuntu 18.7-1.pgdg26.04+5)'), 18);
  assert.equal(majorOf('not postgres'), null);
  assert.equal(clientTool('pg_restore', 16, { RESTORE_PG_BIN: '/opt/pg16/bin' }), '/opt/pg16/bin/pg_restore');
  assert.equal(clientTool('pg_dump', 16, {}, (p) => p === '/usr/lib/postgresql/16/bin/pg_dump'), '/usr/lib/postgresql/16/bin/pg_dump');
  assert.equal(clientTool('pg_dump', 16, {}, () => false), 'pg_dump');
});
