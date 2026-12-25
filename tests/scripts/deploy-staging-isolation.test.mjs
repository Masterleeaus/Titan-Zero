// Issue #473: DEPLOY_ENV=staging must never touch the production PM2 process, port or database.
// Unset DEPLOY_ENV keeps production behaviour (covered by deploy-script.test.mjs). These tests run the real
// scripts in scratch folders with npm, pm2, pg_dump and pg_restore replaced by recording stubs, so no
// package is installed, no database is touched and nothing is restarted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DEPLOY = new URL('../../deploy.sh', import.meta.url);
const START = new URL('../../start-production.sh', import.meta.url);
const HELPER = new URL('../../scripts/staging-deployment-env.sh', import.meta.url);
const [major, minor] = process.versions.node.split('.').map(Number);
const nodeIs22 = major === 22 && minor >= 13;
const skip = process.platform === 'win32' ? 'needs bash' : nodeIs22 ? false : 'deploy.sh requires Node 22.13+';

const PROD_DB = 'postgres://prod-user:prod-secret@db.prod.internal:5432/supercharged';
const STAGING_DB = 'postgres://stg-user:stg-secret@db.prod.internal:5432/supercharged_staging';

function stub(bin, name, body) {
  const path = join(bin, name);
  writeFileSync(path, `#!/bin/bash\necho "${name} $*" >> "$DEPLOY_TEST_LOG"\n${body}\n`);
  chmodSync(path, 0o755);
}

// Runs deploy.sh in a scratch folder. `env` is merged over a clean base; `envFile` is written as .env.
function deploy({ env = {}, envFile = null, registered = 'absent', backup = 'safe' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-stg-'));
  try {
    const app = join(dir, 'app');
    const bin = join(dir, 'bin');
    mkdirSync(join(app, 'scripts'), { recursive: true });
    mkdirSync(bin);
    copyFileSync(DEPLOY, join(app, 'deploy.sh'));
    copyFileSync(HELPER, join(app, 'scripts', 'staging-deployment-env.sh'));
    writeFileSync(join(app, 'package-lock.json'), '{}');
    if (envFile !== null) writeFileSync(join(app, '.env'), envFile);
    writeFileSync(join(app, 'scripts', 'build-plugin-backend.js'), '');
    const log = join(dir, 'calls.log');
    writeFileSync(log, '');
    stub(bin, 'npm', `case "$1 $2" in
  "run db:migrate") echo "migrate-url $DATABASE_URL" >> "$DEPLOY_TEST_LOG" ;;
esac
exit 0`);
    for (const path of ['start-production.sh', 'dist/index.js']) {
      if (path.startsWith('dist/')) mkdirSync(join(app, 'dist'));
      writeFileSync(join(app, path), '# synthetic registered entry only\n');
    }
    const config = {
      pm_cwd: registered === 'wrong' ? dir : app,
      exec_mode: registered === 'interpreter-mode' ? 'cluster_mode' : 'fork_mode',
      exec_interpreter: registered === 'interpreter-wrong' ? join(bin, 'npm') :
        registered === 'interpreter-relative' ? 'node' : process.execPath,
      node_args: registered === 'interpreter-args' ? ['--no-warnings'] : [],
      ...(registered === 'interpreter-alias-args' ? { interpreter_args: '--no-warnings' } : {}),
      pm_exec_path: registered === 'entry-wrong' ? join(bin,'pm2') :
        registered === 'entry-direct' ? join(app,'start-production.sh') :
        registered === 'entry-dist' ? join(app,'dist/index.js') : join(bin,'npm'),
      args: registered === 'entry-direct' || registered === 'entry-dist' ? [] :
        registered === 'entry-args' ? ['run','build'] : ['run','start'],
    };
    if (registered === 'entry-missing') delete config.pm_exec_path;
    if (registered === 'interpreter-missing') delete config.exec_interpreter;
    if (registered === 'interpreter-args-missing') delete config.node_args;
    const row = registered === 'absent' ? [] : [{name:'agentlabs-staging',pm2_env:registered === 'missing' ? {} : config}];
    const wrongRow = [{name:'agentlabs-staging',pm2_env:registered === 'changed-interpreter'
      ? { ...config, node_args: ['--no-warnings'] } : {pm_cwd:dir}}];
    stub(bin, 'pm2', `case "$1" in
  jlist)
    if { [ "${registered}" = "changed" ] || [ "${registered}" = "changed-interpreter" ]; } && [ "$(grep -c '^pm2 jlist$' "$DEPLOY_TEST_LOG")" -ge 3 ]; then
      echo '${JSON.stringify(wrongRow)}'
    else
      echo '${JSON.stringify(row)}'
    fi ;;
  restart|start) exit 0 ;;
  *) exit 2 ;;
esac`);
    stub(bin, 'date', 'echo 20261218T000000Z');
    stub(bin, 'pg_dump', `for a in "$@"; do case "$a" in --file=*) echo dump > "\${a#--file=}" ;; esac; done; exit 0`);
    stub(bin, 'pg_restore', 'exit 0');
    const production = join(dir,'supercharged-backups');
    const staging = join(dir,'backups');
    if (backup === 'alias') { mkdirSync(production); symlinkSync(production, staging, 'dir'); }
    const base = { PATH: `${bin}:${process.env.PATH}`, HOME: dir, DEPLOY_TEST_LOG: log,
      DEPLOY_BACKUP_DIR: backup === 'same' ? production : backup === 'nested' ? join(production,'staging') : staging,
      PRODUCTION_BACKUP_DIR: backup === 'custom' ? staging : production };
    if (backup === 'missing-reference') delete base.PRODUCTION_BACKUP_DIR;
    const result = spawnSync('bash', [join(app, 'deploy.sh')], { env: { ...base, STAGING_APP_DIR: app, ...env }, encoding: 'utf8' });
    const calls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
      .map((line) => line.replace(/(pg_dump .*?--file=)\S+/, '$1<backup>').replace(/(pg_restore (?:--list|--file=\/dev\/null)) \S+/, '$1 <backup>'));
    return { status: result.status, stderr: result.stderr, stdout: result.stdout, calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const stagingEnv = (over = {}) => ({
  DEPLOY_ENV: 'staging',
  STAGING_PM2_NAME: 'agentlabs-staging',
  STAGING_PORT: '5050',
  STAGING_DATABASE_URL: STAGING_DB,
  PRODUCTION_DATABASE_URL: PROD_DB,
  STAGING_AUTH_DATABASE_URL: '',
  PRODUCTION_AUTH_DATABASE_URL: '',
  ...over,
});

const refusedBeforeAnyChange = (r) => {
  assert.notEqual(r.status, 0, r.stdout);
  assert.deepEqual(r.calls, [], `nothing may run: ${r.calls.join('\n')}`);
};

test('staging: refuses when a required variable is missing, with no install, backup, migration or restart', { skip }, () => {
  for (const drop of ['STAGING_PM2_NAME', 'STAGING_PORT', 'STAGING_DATABASE_URL', 'STAGING_AUTH_DATABASE_URL', 'PRODUCTION_AUTH_DATABASE_URL']) {
    const env = stagingEnv();
    delete env[drop];
    const r = deploy({ env });
    refusedBeforeAnyChange(r);
    assert.match(r.stderr, /staging needs STAGING_APP_DIR|STAGING_PM2_NAME/, drop);
  }
});

test('staging: refuses the production PM2 name agentlabs', { skip }, () => {
  const r = deploy({ env: stagingEnv({ STAGING_PM2_NAME: 'agentlabs' }) });
  refusedBeforeAnyChange(r);
  assert.match(r.stderr, /not agentlabs/);
});

test('staging: refuses the production port 5000', { skip }, () => {
  const r = deploy({ env: stagingEnv({ STAGING_PORT: '5000' }) });
  refusedBeforeAnyChange(r);
  assert.match(r.stderr, /other than production port 5000/);
});

test('staging: refuses a non-numeric port or an unsafe PM2 name', { skip }, () => {
  refusedBeforeAnyChange(deploy({ env: stagingEnv({ STAGING_PORT: '50;50' }) }));
  refusedBeforeAnyChange(deploy({ env: stagingEnv({ STAGING_PM2_NAME: 'stg name' }) }));
});

test('staging: refuses when the staging database is the production database', { skip }, () => {
  const sameURL = deploy({ env: stagingEnv({ STAGING_DATABASE_URL: PROD_DB }) });
  refusedBeforeAnyChange(sameURL);
  assert.match(sameURL.stderr, /database name matches production/);

  // Same host, port and database name with a different user or password is still the production database.
  const otherCreds = deploy({ env: stagingEnv({ STAGING_DATABASE_URL: 'postgres://other:pw@DB.prod.internal:5432/supercharged' }) });
  refusedBeforeAnyChange(otherCreds);
  assert.match(otherCreds.stderr, /database name matches production/);
});

test('staging: refuses when PRODUCTION_DATABASE_URL is missing, so the comparison cannot be made', { skip }, () => {
  const env = stagingEnv();
  delete env.PRODUCTION_DATABASE_URL;
  const r = deploy({ env });
  refusedBeforeAnyChange(r);
  assert.match(r.stderr, /PRODUCTION_DATABASE_URL/);
});

test('staging: refuses an unknown DEPLOY_ENV value', { skip }, () => {
  const r = deploy({ env: { DEPLOY_ENV: 'stagging' } });
  refusedBeforeAnyChange(r);
  assert.match(r.stderr, /DEPLOY_ENV must be 'production'/);
});

test('staging: migrates only the staging database and restarts only the staging PM2 name, ignoring production .env and DATABASE_URL', { skip }, () => {
  const r = deploy({
    env: stagingEnv({ DATABASE_URL: PROD_DB }),
    envFile: `DATABASE_URL=${PROD_DB}\n`,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.calls.includes(`migrate-url ${STAGING_DB}`), r.calls.join('\n'));
  assert.ok(!r.calls.some((c) => c.includes(PROD_DB)), 'production URL must not reach any command');
  assert.ok(!r.calls.some((c) => /pm2 (restart|start)(?: npm --name)? agentlabs(?: |$)/.test(c)), r.calls.join('\n'));
  assert.ok(r.calls.some(l => /^pm2 start \/.+\/npm --name agentlabs-staging --cwd \/.+ --execute-command --interpreter \/.+ --node-args {2}-- run start$/.test(l)), r.calls.join('\n'));
});

test('staging: the staging database URL is what the migration runner receives', { skip }, () => {
  const r = deploy({ env: stagingEnv({ DATABASE_URL: PROD_DB }), envFile: `DATABASE_URL=${PROD_DB}\n` });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.calls.some((c) => c.includes('prod-secret')), 'production credentials must not reach any command');
});

test('staging refuses ambiguous port, checkout, database aliases and production auth before mutation', { skip }, () => {
  for (const over of [
    { STAGING_PORT: '05000' },
    { STAGING_APP_DIR: '/home/admin/apps/desk/.' },
    { STAGING_DATABASE_URL: 'postgres://alias/supercharged' },
    { STAGING_DATABASE_URL: 'postgres://host/staging?dbname=supercharged' },
    { STAGING_AUTH_DATABASE_URL: PROD_DB },
    { PRODUCTION_AUTH_DATABASE_URL: 'postgres://auth/supercharged_staging' },
  ]) refusedBeforeAnyChange(deploy({ env: stagingEnv(over) }));
});
test('direct staging start refuses missing database settings before Node launch', { skip }, () => {
  const r = spawnSync('bash', [START.pathname], { env: { PATH: process.env.PATH, DEPLOY_ENV: 'staging', STAGING_PORT: '5050' }, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /staging needs STAGING_APP_DIR/);
});
test('direct staging start overrides inherited main and auth database values', { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'staging-start-'));
  try {
    mkdirSync(join(dir, 'scripts'));
    copyFileSync(START, join(dir, 'start-production.sh'));
    copyFileSync(HELPER, join(dir, 'scripts', 'staging-deployment-env.sh'));
    const fake = join(dir, 'node-bin');
    writeFileSync(fake, '#!/bin/bash\nif [ "$1" = "-p" ]; then version="${SYNTHETIC_NODE_VERSION:-22.13.0}"; if [[ "$2" == *split* ]]; then echo "${version%%.*}"; else echo "$version"; fi; else printf "%s\\n" "$DATABASE_URL" "$AUTH_DATABASE_URL" "$PORT"; fi\n', { mode: 0o755 });
    for (const version of ['22.13.0', '22.22.1', '22.12.9', '22.0.0', '23.0.0', '22.13', 'invalid', '22.013.0']) {
      const r = spawnSync('bash', [join(dir, 'start-production.sh')], { env: {
        PATH: process.env.PATH, NODE_BIN: fake, DATABASE_URL: PROD_DB, AUTH_DATABASE_URL: PROD_DB,
        SYNTHETIC_NODE_VERSION: version, ...stagingEnv({ STAGING_APP_DIR: dir }),
      }, encoding: 'utf8' });
      if (version === '22.13.0' || version === '22.22.1') {
        assert.equal(r.status, 0, r.stderr);
        assert.equal(r.stdout, STAGING_DB + '\n\n5050\n');
      } else {
        assert.notEqual(r.status, 0, version);
        assert.equal(r.stdout, '', 'unsupported Node must not launch');
        assert.match(r.stderr, /Node 22\.13\+ is required/);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('staging refuses registered wrong or missing cwd before installation', { skip }, () => {
  for (const registered of ['wrong','missing','entry-wrong','entry-args','entry-missing','entry-direct']) {
    const r=deploy({env:stagingEnv(),registered});
    assert.notEqual(r.status,0);
    assert.deepEqual(r.calls,['pm2 jlist']);
    assert.match(r.stderr,/cannot verify staging PM2 registration and checkout/);
  }
});
test('staging refuses unsupported interpreter metadata before the first mutation', { skip }, () => {
  for (const registered of ['interpreter-wrong','interpreter-relative','interpreter-missing',
    'interpreter-args','interpreter-alias-args','interpreter-args-missing','interpreter-mode']) {
    const r = deploy({ env: stagingEnv(), registered });
    assert.notEqual(r.status, 0, registered);
    assert.deepEqual(r.calls, ['pm2 jlist'], registered);
    assert.match(r.stderr, /cannot verify staging PM2 registration and checkout/, registered);
  }
});
test('staging refuses a changed interpreter configuration immediately before restart', { skip }, () => {
  const r = deploy({ env: stagingEnv(), registered: 'changed-interpreter' });
  assert.notEqual(r.status, 0);
  assert.ok(r.calls.includes('npm run db:migrate'));
  assert.ok(!r.calls.some(call => /^pm2 (restart|start)/.test(call)));
  assert.match(r.stderr, /cannot verify PM2 registration after migration/);
});
test('staging accepts physically local explicitly registered direct entrypoints', { skip }, () => {
  for (const registered of ['entry-dist']) {
    const r=deploy({env:stagingEnv(),registered});
    assert.equal(r.status,0,r.stderr);
    assert.ok(r.calls.includes('pm2 restart agentlabs-staging --update-env'));
  }
});

test('staging checks registered cwd again immediately before restart', { skip }, () => {
  const r=deploy({env:stagingEnv(),registered:'changed'});
  assert.notEqual(r.status,0);
  assert.ok(r.calls.includes('npm run db:migrate'));
  assert.ok(!r.calls.some(c=>/^pm2 (restart|start)/.test(c)));
  assert.match(r.stderr,/cannot verify PM2 registration after migration/);
  const good=deploy({env:stagingEnv(),registered:'correct'});
  assert.equal(good.status,0,good.stderr);
  assert.ok(good.calls.includes('pm2 restart agentlabs-staging --update-env'));
});
test('staging backup refuses production aliases, nesting and missing custom reference before mutation', { skip }, () => {
  for(const backup of ['same','nested','alias','custom','missing-reference']){
    const r=deploy({env:stagingEnv(),backup});
    refusedBeforeAnyChange(r);
    assert.match(r.stderr,/staging backup/);
  }
});
