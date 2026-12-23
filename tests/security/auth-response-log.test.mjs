import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { omitAuthResponseBody } from '../../server/utils/auth-response-log.ts';

test('all login, session and two-step responses—including team auth—omit bodies', () => {
  for (const path of ['/api/auth', '/api/auth/login', '/api/auth/refresh', '/api/auth/me',
    '/api/auth/two-step/enrol/start', '/api/auth/two-step/enrol/finish', '/api/auth/two-step/backup-codes',
    '/API/Auth/TWO-STEP/SETUP', '/api/admin/auth/cleanup-tokens', '/api/admin/team/auth/me', '/api/team/auth/login']) {
    assert.equal(omitAuthResponseBody(path), true, path);
  }
  assert.equal(omitAuthResponseBody('/api/appointments'), false);
  assert.equal(omitAuthResponseBody('/api/authors'), false);
});

test('mounted request logger gates response capture before JSON stringify', () => {
  const code = readFileSync(new URL('../../server/index.ts', import.meta.url), 'utf8');
  assert.match(code, /if \(!sensitiveInvoice && !omitAuthResponseBody\(path\)\) capturedJsonResponse = bodyJson/);
});
