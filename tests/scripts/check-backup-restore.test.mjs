// Pure helpers of scripts/check-backup-restore.mjs (#254). The database steps run in the boot CI job.
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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
  validateRestoreBaseUrl,
  scratchRestoreUrl,
  RESTORE_UNSAFE_PG_ENV,
  validateRestoreEnvironment,
  validateRestoreCheckout,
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


test('scratch endpoints reject libpq target overrides and retain only one safe SSL option', () => {
  const base = 'postgresql://fixture:synthetic%40pass@127.0.0.1:5432/disposable';
  assert.equal(validateRestoreBaseUrl(base), base);
  for (const suffix of ['?dbname=other_db', '?database=other_db', '?host=other-host', '?hostaddr=10.0.0.1', '?port=5435', '?user=other', '?service=other', '?options=-csearch_path=x', '?sslmode=disable&sslmode=require', '?sslmode=invalid', '?sslmode=disable&dbname=other', '?%64bname=other', '?unknown=x', '#fragment', '#', '?']) {
    assert.throws(() => validateRestoreBaseUrl(base + suffix), /without target overrides/, suffix);
    assert.throws(() => scratchRestoreUrl(base + suffix, 'restore_src_1'), /without target overrides/, suffix);
  }
  assert.equal(scratchRestoreUrl(base + '?sslmode=disable', 'restore_src_1'), 'postgresql://fixture:synthetic%40pass@127.0.0.1:5432/restore_src_1?sslmode=disable');
  assert.equal(scratchRestoreUrl('postgres://fixture@[::1]/disposable?sslmode=verify-full','restore_dst_1'), 'postgres://fixture@[::1]:5432/restore_dst_1?sslmode=verify-full');
  for (const raw of ['https://fixture@localhost/disposable','postgres:///disposable','postgres://localhost/disposable','postgres://fixture@host1,host2/disposable','postgres://fixture@%2Ftmp/disposable','postgres://fixture@localhost/a/b','postgres://fixture@localhost/a%2Fb','postgres://fixture@localhost:0/disposable','postgres://fixture@localhost:65536/disposable','postgres://fixture:bad%00@localhost/disposable','postgres://fixture@localhost/disposable\n']) {
    assert.throws(() => validateRestoreBaseUrl(raw), /without target overrides/, raw);
  }
  for (const name of ['production;DROP DATABASE x','../db','a-b','']) assert.throws(() => scratchRestoreUrl(base,name), /Invalid scratch database name/);
});

test('invalid scratch URI refuses before any pg import, client probe, dump, or drop', () => {
  const script = fileURLToPath(new URL('../../scripts/check-backup-restore.mjs', import.meta.url));
  const result = spawnSync(process.execPath,[script],{env:{...process.env,RESTORE_PG_DISPOSABLE:'true',RESTORE_PG_URL:'postgres://fixture:synthetic-not-logged@127.0.0.1:1/disposable?dbname=unintended'},encoding:'utf8',timeout:3000});
  assert.equal(result.error,undefined);
  assert.equal(result.status,2);
  assert.match(result.stderr,/without target overrides/);
  assert.doesNotMatch(result.stdout+result.stderr,/synthetic-not-logged|ECONNREFUSED|unintended/);
});


test('inherited libpq target, service, and session overrides fail closed before any connection', () => {
  assert.doesNotThrow(() => validateRestoreEnvironment({}));
  // Docker CI's container ID and non-target authentication fallback remain usable.
  assert.doesNotThrow(() => validateRestoreEnvironment({PG_CONTAINER:'synthetic',PGPASSWORD:'synthetic'}));
  const script=fileURLToPath(new URL('../../scripts/check-backup-restore.mjs',import.meta.url));
  const clean=Object.fromEntries(Object.entries(process.env).filter(([key])=>!RESTORE_UNSAFE_PG_ENV.includes(key)));
  assert.deepEqual(RESTORE_UNSAFE_PG_ENV,['PGHOST','PGHOSTADDR','PGPORT','PGDATABASE','PGUSER','PGSERVICE','PGSERVICEFILE','PGSYSCONFDIR','PGOPTIONS','PGSSLMODE','PGREQUIRESSL']);
  for(const key of RESTORE_UNSAFE_PG_ENV){
    assert.throws(()=>validateRestoreEnvironment({[key]:''}),/Unset inherited PostgreSQL/);
    const result=spawnSync(process.execPath,[script],{encoding:'utf8',timeout:3000,env:{...clean,RESTORE_PG_DISPOSABLE:'true',RESTORE_PG_URL:'postgres://fixture:synthetic-not-logged@127.0.0.1:1/disposable',[key]:'synthetic-override-not-logged'}});
    assert.equal(result.error,undefined,key);assert.equal(result.status,2,key);
    assert.match(result.stderr,/Unset inherited PostgreSQL/,key);
    assert.doesNotMatch(result.stdout+result.stderr,/synthetic-not-logged|synthetic-override-not-logged|ECONNREFUSED/,key);
  }
});


test('runtime dotenv files are refused in the actual scratch CLI before importing pg or loading migration config', () => {
  const dir=mkdtempSync(join(tmpdir(),'restore-dotenv-fixture-'));
  try {
    const scripts=join(dir,'scripts');mkdirSync(scripts);
    for(const file of ['check-backup-restore.mjs','check-rollback-floor.mjs']){
      copyFileSync(fileURLToPath(new URL('../../scripts/'+file,import.meta.url)),join(scripts,file));
    }
    writeFileSync(join(dir,'.env.example'),'TEMPLATE_ONLY=1');
    assert.doesNotThrow(()=>validateRestoreCheckout(dir));
    const clean=Object.fromEntries(Object.entries(process.env).filter(([key])=>!RESTORE_UNSAFE_PG_ENV.includes(key)));
    for(const file of ['.env','.env.local','.env.development.local','.env.production','.env.test']){
      writeFileSync(join(dir,file),'DATABASE_URL=synthetic-not-logged\nPGHOSTADDR=synthetic-not-logged\n');
      assert.throws(()=>validateRestoreCheckout(dir),/clean disposable restore checkout/);
      const result=spawnSync(process.execPath,[join(scripts,'check-backup-restore.mjs')],{encoding:'utf8',timeout:3000,env:{...clean,RESTORE_PG_DISPOSABLE:'true',RESTORE_PG_URL:'postgres://fixture:synthetic-not-logged@127.0.0.1:1/disposable'}});
      assert.equal(result.error,undefined,file);assert.equal(result.status,2,file);
      assert.match(result.stderr,/clean disposable restore checkout/,file);
      assert.doesNotMatch(result.stdout+result.stderr,/synthetic-not-logged|ECONNREFUSED|ERR_MODULE_NOT_FOUND/,file);
      rmSync(join(dir,file));
    }
    assert.doesNotThrow(()=>validateRestoreCheckout(dir));
  } finally {rmSync(dir,{recursive:true,force:true});}
});
