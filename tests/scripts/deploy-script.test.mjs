// Issue #702: deploy.sh installs exactly the locked packages, backs up the database, applies the migrations
// and restarts the app only when every step before it succeeded. These tests run the real script in a
// scratch folder with npm, pm2, pg_dump and pg_restore replaced by stubs that record their calls, so no
// package is installed, no database is touched and nothing is restarted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = new URL('../../deploy.sh', import.meta.url);
const [major, minor] = process.versions.node.split('.').map(Number);
const nodeIs22 = major === 22 && minor >= 13;
const skip = process.platform === 'win32' ? 'needs bash' : nodeIs22 ? false : 'deploy.sh requires Node 22.13+';

const backupOnlyKeys = ['BACKUP_DATABASE_URL','STAGING_BACKUP_DATABASE_URL','deploy_backup_prod','deploy_backup_stage','BACKUP_TARGET'];

function stub(bin, name, body) {
  const path = join(bin, name);
  writeFileSync(path, `#!/bin/bash\necho "${name} $*" >> "$DEPLOY_TEST_LOG"\nfor key in ${backupOnlyKeys.join(" ")}; do [[ ! -v "$key" ]] || exit 91; done\n${body}\n`);
  chmodSync(path, 0o755);
}

function run({ lockfile = true, databaseUrl = 'postgres://deploy-test/none', envFile = null, fail = {}, repeat = 1, pm2Count = 1, pm2Name = 'agentlabs', trackRegistration = false, extraEnv = {}, backupFolder = 'supercharged-backups', registration = 'valid', postRegistration = null, expectedBackupPassword = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-sh-'));
  try {
    const app = join(dir, 'app');
    const bin = join(dir, 'bin');
    mkdirSync(join(app, 'scripts'), { recursive: true });
    mkdirSync(bin);
    copyFileSync(SCRIPT, join(app, 'deploy.sh'));
    copyFileSync(new URL('../../scripts/staging-deployment-env.sh', import.meta.url), join(app, 'scripts', 'staging-deployment-env.sh'));
    if (lockfile) writeFileSync(join(app, 'package-lock.json'), '{}');
    if (envFile !== null) writeFileSync(join(app, '.env'), envFile);
    writeFileSync(join(app, 'scripts', 'build-plugin-backend.js'),
      `if (${JSON.stringify(backupOnlyKeys)}.some(key=>Object.hasOwn(process.env,key))) process.exit(91); require('fs').appendFileSync(process.env.DEPLOY_TEST_LOG, 'plugin-backend\\n');`);
    const log = join(dir, 'calls.log');
    writeFileSync(log, '');
    const failIf = (key) => (fail[key] ? 'exit 1' : 'exit 0');
    stub(bin, 'npm', `case "$1 $2" in
  "ci "*) ${failIf('ci')} ;;
  "run build") ${failIf('build')} ;;
  "run db:migrate") echo "migrate-url $DATABASE_URL" >> "$DEPLOY_TEST_LOG"; if [ -n "\${BACKUP_DATABASE_URL:-}\${STAGING_BACKUP_DATABASE_URL:-}" ]; then exit 91; fi; ${failIf('migrate')} ;;
esac
exit 0`);
    mkdirSync(join(app,'dist'));
    writeFileSync(join(app,'dist','index.js'),'// synthetic entry');
    const pm2Row = mode => ({name:pm2Name,pm2_env:{
      pm_cwd: mode === 'cwd' ? dir : app,
      pm_exec_path: mode === 'entry' ? join(bin,'pm2') : mode === 'direct' ? join(app,'dist','index.js') : join(bin,'npm'),
      args: mode === 'args' ? ['run','build'] : mode === 'direct' ? [] : ['run','start'],
      exec_mode: mode === 'mode' ? 'cluster_mode' : 'fork_mode',
      exec_interpreter: mode === 'interpreter' ? join(bin,'npm') : mode === 'relative' ? 'node' : process.execPath,
      node_args: mode === 'node-args' ? ['--no-warnings'] : [],
      ...(mode === 'alias-args' ? {interpreter_args:['--no-warnings']} : {}),
    }});
    stub(bin, 'pm2', `case "$1" in
  jlist)
    ${trackRegistration ? 'if [ -f "$DEPLOY_TEST_LOG.pm2" ]; then cat "$DEPLOY_TEST_LOG.pm2"; exit 0; fi' : ''}
    ${fail.pm2Registry ? 'exit 1' : ''}
    ${fail.pm2PostRegistry ? `if [ "$(grep -c '^pm2 jlist$' "$DEPLOY_TEST_LOG")" -gt 1 ]; then exit 1; fi` : ''}
    ${fail.pm2Malformed ? "echo invalid-json; exit 0" : ''}
    ${postRegistration ? `if [ "$(grep -c '^pm2 jlist$' "$DEPLOY_TEST_LOG")" -gt 1 ]; then echo '${JSON.stringify(postRegistration==='absent'?[]:[pm2Row(postRegistration)])}'; exit 0; fi` : ''}
    echo '${JSON.stringify(Array.from({length:pm2Count},()=>pm2Row(registration)))}' ;;
  restart) ${failIf('restart')} ;;
  start) ${trackRegistration ? `node -e '
    const fs = require("node:fs");
    const a = process.argv.slice(1);
    const option = name => a[a.indexOf(name) + 1];
    const at = a.indexOf("--");
    if (a[0] !== "start" || !a.includes("--execute-command") || !a.includes("--node-args") ||
        option("--node-args") !== "" || at < 0) process.exit(87);
    fs.writeFileSync(process.env.DEPLOY_TEST_LOG + ".pm2", JSON.stringify([{
      name: option("--name"), pm2_env: {pm_cwd: option("--cwd"), pm_exec_path: a[1],
        args: a.slice(at + 1), exec_mode: "fork_mode", exec_interpreter: option("--interpreter"), node_args: []}
    }]));
  ' -- "$@"` : failIf('start')} ;;
  *) exit 2 ;;
esac`);
    writeFileSync(join(bin, 'date'), '#!/bin/bash\necho 20261214T173800Z\n', { mode: 0o755 });
    stub(bin, 'pg_dump', `${expectedBackupPassword === null ? '' : `[[ "\${PGPASSWORD:-}" == ${JSON.stringify(expectedBackupPassword)} ]] || exit 92`}
${fail.dump ? 'exit 1' : ''}
for a in "$@"; do case "$a" in --file=*) f="\${a#--file=}"; echo dump > "$f" ;; esac; done
exit 0`);
    stub(bin, 'pg_restore', `case "$1" in
  --list) ${failIf('restore')} ;;
  --file=/dev/null) ${failIf('payload')} ;;
  *) exit 2 ;;
esac`);
    const env = { PATH: `${bin}:${process.env.PATH}`, HOME: dir, DEPLOY_TEST_LOG: log, ...extraEnv };
    if (databaseUrl) env.DATABASE_URL = databaseUrl;
    if (env.DEPLOY_ENV === 'staging') env.STAGING_APP_DIR = app;
    let result;
    for (let i = 0; i < repeat; i++) {
      result = spawnSync('bash', [join(app, 'deploy.sh')], { env, encoding: 'utf8' });
      if (result.status !== 0) break;
    }
    const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
      .map((line) => line.replace(/^(pg_dump .*?--file=)\S+/, '$1<backup>').replace(/(pg_restore (?:--list|--file=\/dev\/null)) \S+/, '$1 <backup>'));
    const backupDir = join(dir, backupFolder);
    const backups = existsSync(backupDir) ? 'yes' : 'no';
    const files = backups === 'yes' ? readdirSync(backupDir).map(name => ({ name, mode: statSync(join(backupDir, name)).mode & 0o777 })) : [];
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, calls, backups, files, productionBackups: existsSync(join(dir, 'supercharged-backups')), envFileAfter: envFile === null ? null : readFileSync(join(app, '.env'), 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('deploy.sh: npm ci, build, backup, migrate, then restart, in that order', { skip }, () => {
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls, [
    'npm ci',
    'npm run build',
    'plugin-backend',
    'pm2 jlist',
    'pg_dump --format=custom --no-owner --file=<backup> --dbname=postgres://deploy-test/none',
    'pg_restore --list <backup>',
    'pg_restore --file=/dev/null <backup>',
    'npm run db:migrate',
    'migrate-url postgres://deploy-test/none',
    'pm2 jlist',
    'pm2 restart agentlabs',
  ]);
});

test('deploy.sh: a failed migration stops the deploy before the restart', { skip }, () => {
  const r = run({ fail: { migrate: true } });
  assert.notEqual(r.status, 0);
  assert.ok(!r.calls.some((c) => /^pm2 (restart|start)/.test(c)), r.calls.join('\n'));
  assert.match(r.stderr, /a migration failed/);
  assert.match(r.stderr, /Earlier migrations may have committed/);
  assert.equal(r.files.length, 1, 'retain the decoded pre-migration backup');
});

test('deploy.sh: a failed or unreadable backup stops the deploy before any migration', { skip }, () => {
  for (const fail of [{ dump: true }, { restore: true }, { payload: true }]) {
    const r = run({ fail });
    assert.notEqual(r.status, 0, JSON.stringify(fail));
    assert.deepEqual(r.files, [], 'failed archive must not be published');
    assert.ok(!r.calls.some((c) => c.includes('db:migrate') || /^pm2 (restart|start)/.test(c)), r.calls.join('\n'));
  }
});

test('deploy.sh: npm ci failing (lockfile out of sync) or a failed build stops before the database is touched', { skip }, () => {
  for (const fail of [{ ci: true }, { build: true }]) {
    const r = run({ fail });
    assert.notEqual(r.status, 0, JSON.stringify(fail));
    assert.ok(!r.calls.some((c) => c.startsWith('pg_dump') || c.includes('db:migrate') || c.startsWith('pm2')), r.calls.join('\n'));
  }
  assert.match(run({ fail: { ci: true } }).stderr, /don't run npm install on the server/);
});

test('deploy.sh: no lockfile, no install', { skip }, () => {
  const r = run({ lockfile: false });
  assert.notEqual(r.status, 0);
  assert.deepEqual(r.calls, []);
  assert.match(r.stderr, /package-lock\.json is missing/);
});

test('deploy.sh: DATABASE_URL is read from .env when the environment has none, and its absence stops the deploy', { skip }, () => {
  const fromFile = run({ databaseUrl: null, envFile: '# comment\nOTHER=1\nDATABASE_URL="postgres://from-env-file/db"\n' });
  assert.equal(fromFile.status, 0, fromFile.stderr);
  assert.ok(fromFile.calls.includes('migrate-url postgres://from-env-file/db'), fromFile.calls.join('\n'));

  const none = run({ databaseUrl: null });
  assert.notEqual(none.status, 0);
  assert.ok(!none.calls.some((c) => c.startsWith('pg_dump') || c.includes('db:migrate') || c.startsWith('pm2')));
  assert.match(none.stderr, /DATABASE_URL is not set/);
});

test('deploy.sh never runs npm install and never pulls code', () => {
  const source = readFileSync(SCRIPT, 'utf8');
  const code = source.split('\n').filter((l) => !l.trim().startsWith('#') && !l.includes('echo')).join('\n');
  assert.doesNotMatch(code, /npm install\b/);
  assert.doesNotMatch(code, /git (pull|fetch|reset)/);
  assert.match(source, /^set -euo pipefail$/m);
});

test('deploy.sh: same-second attempts keep distinct private backup files', { skip }, () => {
  const r = run({ repeat: 2 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.files.length, 2);
  for (const file of r.files) {
    assert.match(file.name, /^pre-deploy-20261214T173800Z-[A-Za-z0-9]{6}\.dump$/);
    assert.equal(file.mode, 0o600);
  }
  assert.equal(r.calls.filter(c => c === 'pm2 restart agentlabs').length, 2);
});


test('deploy.sh: failed or ambiguous PM2 inspection stops before backup or migration', { skip }, () => {
  for (const options of [{fail:{pm2Registry:true}}, {fail:{pm2Malformed:true}}, {pm2Count:2}]) {
    const r = run(options);
    assert.notEqual(r.status,0);
    assert.match(r.stderr,/cannot verify a unique PM2/);
    assert.ok(!r.calls.some(c => c.startsWith('pg_dump') || c.includes('db:migrate') || /^pm2 (start|restart)/.test(c)));
  }
});

test('deploy.sh: production refuses unrelated or ambiguous process identity before backup or migration', { skip }, () => {
  for (const registration of ['cwd','entry','args','mode','interpreter','relative','node-args','alias-args']) {
    const r = run({registration});
    assert.notEqual(r.status,0,registration);
    assert.match(r.stderr,/cannot verify a unique PM2/);
    assert.ok(!r.calls.some(c => c.startsWith('pg_dump') || c.includes('db:migrate') || /^pm2 (start|restart)/.test(c)));
  }
});
test('deploy.sh: production accepts exact native dist entry and refuses identity changes after migration', { skip }, () => {
  const direct=run({registration:'direct'});
  assert.equal(direct.status,0,direct.stderr);
  assert.equal(direct.calls.at(-1),'pm2 restart agentlabs');
  const changed=run({postRegistration:'cwd'});
  assert.notEqual(changed.status,0);
  assert.match(changed.stderr,/cannot verify PM2 registration after migration/);
  assert.equal(changed.files.length,1);
  assert.ok(changed.calls.includes('npm run db:migrate'));
  assert.ok(!changed.calls.some(c => /^pm2 (start|restart)/.test(c)));
});
test('deploy.sh: refuses a process appearing or disappearing between preflight and post-migration check', { skip }, () => {
  for (const options of [{postRegistration:'absent'},{pm2Count:0,postRegistration:'valid'}]) {
    const r=run(options);
    assert.notEqual(r.status,0);
    assert.match(r.stderr,/PM2 registration appeared or disappeared after migration/);
    assert.equal(r.files.length,1);
    assert.ok(r.calls.includes('npm run db:migrate'));
    assert.ok(!r.calls.some(c => /^pm2 (start|restart)/.test(c)));
  }
});
test('deploy.sh: confirmed first production registration passes the next exact restart without updating environment', { skip }, () => {
  const r=run({pm2Count:0,trackRegistration:true,repeat:2});
  assert.equal(r.status,0,r.stderr);
  assert.equal(r.calls.filter(c=>c.startsWith('pm2 start')).length,1);
  assert.equal(r.calls.filter(c=>c==='pm2 restart agentlabs').length,1);
  assert.ok(!r.calls.some(c=>c.includes('--update-env')));
});

test('deploy.sh: a failed restart never attempts a second start and retains backup', { skip }, () => {
  const r = run({fail:{restart:true}});
  assert.notEqual(r.status,0);
  assert.match(r.stderr,/No fallback start attempted/);
  assert.equal(r.files.length,1);
  assert.equal(r.calls.filter(c => c === 'pm2 restart agentlabs').length,1);
  assert.ok(!r.calls.some(c => c.startsWith('pm2 start')));
});

test('deploy.sh: a confirmed absent app starts once; initial start failure remains failure', { skip }, () => {
  const r = run({pm2Count:0});
  assert.equal(r.status,0,r.stderr);
  assert.equal(r.calls.filter(c => /^pm2 start \/.+\/npm --name agentlabs --cwd \/.+ --execute-command --interpreter \/.+ --node-args {2}-- run start$/.test(c)).length,1);
  assert.ok(!r.calls.some(c => c.startsWith('pm2 restart')));
  const failed = run({pm2Count:0,fail:{start:true}});
  assert.notEqual(failed.status,0);
  assert.match(failed.stderr,/initial start failed/);
  assert.equal(failed.files.length,1);
});


test('deploy.sh: post-migration PM2 inspection failure retains backup and refuses restart or start', { skip }, () => {
  const r = run({fail:{pm2PostRegistry:true}});
  assert.notEqual(r.status,0);
  assert.match(r.stderr,/cannot verify PM2 registration after migration/);
  assert.equal(r.files.length,1);
  assert.ok(r.calls.includes('npm run db:migrate'));
  assert.ok(!r.calls.some(c => /^pm2 (start|restart)/.test(c)));
});

// #473: explicit staging keeps its own PM2 registration and backup directory.
const explicit = { DEPLOY_ENV: 'staging', STAGING_PM2_NAME: 'titanzero-staging', STAGING_PORT: '5100',
  STAGING_DATABASE_URL: 'postgres://stage/staging_db', STAGING_AUTH_DATABASE_URL: '',
  PRODUCTION_DATABASE_URL: 'postgres://prod/production_db', PRODUCTION_AUTH_DATABASE_URL: '' };
test('deploy.sh: staging restarts only its own app and backup directory', { skip }, () => {
  const r = run({ pm2Name: 'titanzero-staging', extraEnv: explicit, backupFolder: 'supercharged-backups-titanzero-staging' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls.at(-1), 'pm2 restart titanzero-staging --update-env');
  assert.ok(r.calls.includes('migrate-url postgres://stage/staging_db'));
  assert.equal(r.files.length, 1);
  assert.equal(r.productionBackups, false);
});
test('deploy.sh: staging starts once under its own name', { skip }, () => {
  const r = run({ pm2Count: 0, extraEnv: explicit, backupFolder: 'supercharged-backups-titanzero-staging' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.calls.at(-1), /^pm2 start \/.+\/npm --name titanzero-staging --cwd \/.+ --execute-command --interpreter \/.+ --node-args {2}-- run start$/);
});
test('deploy.sh: first staging registration passes the next staging restart inspection', { skip }, () => {
  const r = run({ pm2Count: 0, trackRegistration: true, repeat: 2, extraEnv: explicit, backupFolder: 'supercharged-backups-titanzero-staging' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls.filter(call => call.startsWith('pm2 start')).length, 1);
  assert.equal(r.calls.filter(call => call === 'pm2 restart titanzero-staging --update-env').length, 1);
  assert.equal(r.productionBackups, false);
});
test('deploy.sh: legacy name-only staging fails closed even with .env port', { skip }, () => {
  const r = run({ extraEnv: { DEPLOY_PM2_NAME: 'titanzero-staging' }, envFile: 'PORT=5100\n' });
  assert.notEqual(r.status, 0);
  assert.deepEqual(r.calls, []);
  assert.match(r.stderr, /requires explicit DEPLOY_ENV=staging/);
});
test('deploy.sh: an unsafe PM2 name stops before install', { skip }, () => {
  for (const name of ['-staging', 'a b', 'x;rm', 'a/b', 'x'.repeat(65)]) {
    const r = run({ extraEnv: { DEPLOY_PM2_NAME: name } });
    assert.notEqual(r.status, 0);
    assert.deepEqual(r.calls, []);
    assert.match(r.stderr, /DEPLOY_PM2_NAME may only use/);
  }
});

test('deploy.sh: production defaults are unchanged when DEPLOY_PM2_NAME is unset, whatever PORT says', { skip }, () => {
  const r = run({ extraEnv: { PORT: '5000' } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls.at(-1), 'pm2 restart agentlabs');
  assert.equal(r.files.length, 1);
});

test('deploy.sh: separate backup login targets the same database without leaking into migration', { skip }, () => {
  const databaseUrl = "postgres://app:synthetic@db.test:5432/titan";
  const backup = "postgres://backup:fixture-elevated-only@db.test/titan";
  const r = run({ databaseUrl, expectedBackupPassword:'fixture-elevated-only', extraEnv: { BACKUP_DATABASE_URL: backup, STAGING_BACKUP_DATABASE_URL:'ignored-staging', deploy_backup_prod:'poison', deploy_backup_stage:'poison', BACKUP_TARGET:'poison' } });
  assert.doesNotMatch(r.stdout+r.stderr+r.calls.join('\n'), /fixture-elevated-only|ignored-staging|poison/);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.calls.some(c => c.includes("--dbname=postgres://backup@db.test/titan") && !c.includes("synthetic")));
  assert.ok(r.calls.includes("migrate-url " + databaseUrl));
  for (const bad of ["postgres://backup:synthetic@other.test/titan", "postgres://backup:synthetic@db.test/other", backup + "?host=other.test"]) {
    const denied = run({ databaseUrl, extraEnv: { BACKUP_DATABASE_URL: bad } });
    assert.notEqual(denied.status, 0);
    assert.match(denied.stderr, /backup and migration must identify the same/);
    assert.ok(!denied.calls.some(c => c.startsWith("pg_dump") || c.includes("db:migrate") || /^pm2 (restart|start)/.test(c)));
  }
});

test('deploy.sh: staging ignores inherited production backup credentials and validates its explicit backup target', { skip }, () => {
  const options = { pm2Name: 'titanzero-staging', backupFolder: 'supercharged-backups-titanzero-staging' };
  const production = 'postgres://backup:synthetic@prod/production_db';
  const fallback = run({ ...options, extraEnv: { ...explicit, BACKUP_DATABASE_URL: production } });
  assert.equal(fallback.status, 0, fallback.stderr);
  assert.ok(fallback.calls.some(c => c.includes('--dbname=postgres://stage/staging_db')));
  const configured = run({ ...options, expectedBackupPassword:'fixture-stage-only', extraEnv: { ...explicit, BACKUP_DATABASE_URL: production, STAGING_BACKUP_DATABASE_URL: 'postgres://backup:fixture-stage-only@stage/staging_db' } });
  assert.doesNotMatch(configured.stdout+configured.stderr+configured.calls.join('\n'), /fixture-stage-only/);
  assert.equal(configured.status, 0, configured.stderr);
  assert.ok(configured.calls.some(c => c.includes('--dbname=postgres://backup@stage/staging_db')));
  assert.ok(!configured.calls.some(c => c.includes('production_db')));
  const wrong = run({ ...options, extraEnv: { ...explicit, STAGING_BACKUP_DATABASE_URL: production } });
  assert.notEqual(wrong.status, 0);
  assert.ok(!wrong.calls.some(c => c.startsWith('pg_dump') || c.includes('db:migrate') || /^pm2 (restart|start)/.test(c)));
});


test('deploy.sh: inherited libpq target and session overrides refuse before any external command', {skip:process.platform==='win32'?'needs bash':false},()=>{
  const dir=mkdtempSync(join(tmpdir(),'deploy-pg-override-'));
  try {
    const bin=join(dir,'bin');mkdirSync(bin);const log=join(dir,'calls');writeFileSync(log,'');
    // An attempted external command must fail and leave an observable trace.
    // The refusal should occur before even dirname, a Node version probe or PM2.
    for(const command of ['dirname','node','npm','pm2','pg_dump','pg_restore','date','mkdir','chmod'])stub(bin,command,'exit 91');
    const script=join(dir,'deploy.sh');copyFileSync(SCRIPT,script);
    const keys=['PGHOST','PGHOSTADDR','PGPORT','PGDATABASE','PGUSER','PGSERVICE','PGSERVICEFILE','PGSYSCONFDIR','PGOPTIONS','PGSSLMODE','PGREQUIRESSL'];
    for(const mode of ['production','staging'])for(const key of keys)for(const value of ['synthetic-override-not-logged','']){
      const result=spawnSync('/bin/bash',[script],{encoding:'utf8',env:{PATH:bin,HOME:dir,DEPLOY_ENV:mode,DEPLOY_TEST_LOG:log,DATABASE_URL:'postgres://fixture:synthetic-not-logged@localhost/disposable', [key]:value}});
      assert.equal(result.error,undefined,key);assert.equal(result.status,1,`${mode}:${key}`);
      assert.match(result.stderr,/Unset inherited PostgreSQL target, service and session overrides/,`${mode}:${key}`);
      assert.doesNotMatch(result.stdout+result.stderr,/synthetic-override-not-logged|synthetic-not-logged/);
      assert.equal(readFileSync(log,'utf8'),'');
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});


test('deploy.sh: dotenv target and session overrides refuse before any external command without altering .env', {skip:process.platform==='win32'?'needs bash':false},()=>{
  const dir=mkdtempSync(join(tmpdir(),'deploy-dotenv-override-'));
  try {
    const bin=join(dir,'bin');mkdirSync(bin);const log=join(dir,'calls');writeFileSync(log,'');
    for(const command of ['dirname','node','npm','pm2','pg_dump','pg_restore','date','mkdir','chmod'])stub(bin,command,'exit 91');
    const script=join(dir,'deploy.sh');copyFileSync(SCRIPT,script);const file=join(dir,'.env');
    const keys=['PGHOST','PGHOSTADDR','PGPORT','PGDATABASE','PGUSER','PGSERVICE','PGSERVICEFILE','PGSYSCONFDIR','PGOPTIONS','PGSSLMODE','PGREQUIRESSL'];
    for(const mode of ['production','staging'])for(const key of keys)for(const line of [` ${key} =synthetic-override-not-logged`, `\u00a0${key}\u3000=`, `\ufeff${key}=synthetic-override-not-logged`]){
      const content=`# synthetic fixture\r\nDATABASE_URL=postgres://fixture:synthetic-not-logged@localhost/disposable\r\n${line}`;
      writeFileSync(file,content);
      const result=spawnSync('/bin/bash',[script],{encoding:'utf8',env:{PATH:bin,HOME:dir,DEPLOY_ENV:mode,DEPLOY_TEST_LOG:log}});
      assert.equal(result.error,undefined,key);assert.equal(result.status,1,`${mode}:${key}`);
      assert.match(result.stderr,/Remove PostgreSQL target, service and session overrides from the deployment dotenv file/,`${mode}:${key}`);
      assert.doesNotMatch(result.stdout+result.stderr,/synthetic-override-not-logged|synthetic-not-logged/);
      assert.equal(readFileSync(log,'utf8'),'');assert.equal(readFileSync(file,'utf8'),content);
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('deploy.sh: dotenv backup keys refuse before any external command without altering .env', {skip:process.platform==='win32'?'needs bash':false},()=>{
  const dir=mkdtempSync(join(tmpdir(),'deploy-dotenv-backup-'));
  try {
    const bin=join(dir,'bin');mkdirSync(bin);const log=join(dir,'calls');writeFileSync(log,'');
    for(const command of ['dirname','node','npm','pm2','pg_dump','pg_restore','date','mkdir','chmod'])stub(bin,command,'exit 91');
    const script=join(dir,'deploy.sh');copyFileSync(SCRIPT,script);const file=join(dir,'.env');
    const keys=['BACKUP_DATABASE_URL','STAGING_BACKUP_DATABASE_URL'];
    for(const mode of ['production','staging'])for(const key of keys)for(const line of [` ${key} =synthetic-override-not-logged`, `\u00a0${key}\u3000=`, `\ufeff${key}=synthetic-override-not-logged`]){
      const content=`# synthetic fixture\r\nDATABASE_URL=postgres://fixture:synthetic-not-logged@localhost/disposable\r\n${line}`;
      writeFileSync(file,content);
      const result=spawnSync('/bin/bash',[script],{encoding:'utf8',env:{PATH:bin,HOME:dir,DEPLOY_ENV:mode,DEPLOY_TEST_LOG:log}});
      assert.equal(result.error,undefined,key);assert.equal(result.status,1,`${mode}:${key}`);
      assert.match(result.stderr,/Remove deployment-only backup credentials from the deployment dotenv file/,`${mode}:${key}`);
      assert.doesNotMatch(result.stdout+result.stderr,/synthetic-override-not-logged|synthetic-not-logged/);
      assert.equal(readFileSync(log,'utf8'),'');assert.equal(readFileSync(file,'utf8'),content);
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('deploy.sh: normal dotenv configuration is preserved and override names in comments or unrelated values are ignored', {skip},()=>{
  const content='# PGHOSTADDR=comment-only\nDATABASE_URL=postgres://fixture:synthetic@localhost/disposable\nPORT=5000\nSAFE_NOTE=PGOPTIONS=not-a-key\n';
  const r=run({databaseUrl:null,envFile:content});
  assert.equal(r.status,0,r.stderr);assert.equal(r.envFileAfter,content);assert.equal(r.files.length,1);
  assert.ok(r.calls.some(call=>call.startsWith('pg_dump')&&call.includes('--dbname=postgres://fixture@localhost/disposable')));
  assert.ok(r.calls.includes('migrate-url postgres://fixture:synthetic@localhost/disposable'));
});
