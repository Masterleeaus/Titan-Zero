// Actual mounted password and two-step HTTP handlers, real disposable PostgreSQL challenge storage.
// tsx resolves the production application's alias imports; the test child never uses a live database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { enabled } from './support/tenancy-migration-chain.mjs';

test('mounted admin and ordinary sign-ins fail closed or issue a valid company-bound session', {
  skip: enabled ? false : 'set TENANT_PG_DISPOSABLE=true and TEST_DATABASE_URL',
  timeout: 120000,
}, () => {
  const fixture = fileURLToPath(new URL('./support/admin-auth-http-fixture.mjs', import.meta.url));
  const result = spawnSync(process.execPath, ['--import', 'tsx', fixture], {
    encoding: 'utf8', timeout: 110000, env: process.env,
  });
  // Do not echo child output: authentication fixtures handle simulated secret material.
  assert.equal(result.status, 0, 'disposable auth HTTP fixture did not finish successfully');
  assert.match(result.stdout ?? '', /ADMIN_AUTH_HTTP_OK/);
});
