// Pure denial/source checks: no app mount, database, provider, payment or quote action.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isNativeV1Path, nativeV1ActorOnly } from '../../server/api/v1/native-auth.ts';
import { preserveNativeContactsAuth } from '../../server/plugins/team-management-adapter.ts';

test('native v1 prefix preserves the original bearer and only bypasses the intended path family', () => {
  let adapterCalls = 0;
  let nextCalls = 0;
  const fake = preserveNativeContactsAuth((req, _res, next) => {
    adapterCalls++;
    req.headers.authorization = 'Bearer synthetic-parent';
    next();
  });
  const nativePaths = ['/v1', '/V1/', '/v1/staff', '/api/V1/calendars/id', '/api/v1/bookings/id', '/v1/openapi.json', '/v1/quotes/id'];
  for (const path of nativePaths) {
    assert.equal(isNativeV1Path(path), true);
    const req = { path, method: 'GET', headers: { authorization: 'Bearer original-native' } };
    fake(req, {}, () => nextCalls++);
    assert.equal(req.headers.authorization, 'Bearer original-native');
  }
  assert.equal(adapterCalls, 0);
  for (const path of ['/v10', '/v1-extra', '/api/v1-extra', '/api/public/widget/session/start', '/api/tools']) {
    assert.equal(isNativeV1Path(path), false);
    const req = { path, method: 'GET', headers: { authorization: 'Bearer original-native' } };
    fake(req, {}, () => nextCalls++);
    assert.equal(req.headers.authorization, 'Bearer synthetic-parent');
  }
  assert.equal(adapterCalls, 5);
  assert.equal(nextCalls, nativePaths.length + 5);
});

test('pre-existing legacy parent context is refused without reaching native auth or business work', () => {
  for (const req of [{isTeamMember:true}, {teamMember:{userId:'synthetic-parent'}}, {adminTeamMember:{userId:'synthetic-admin'}}]) {
    const headers = {};
    let denial;
    nativeV1ActorOnly(req, { setHeader: (k,v) => { headers[k] = v; }, status: status => ({json: body => { denial = {status,body}; }}) }, () => assert.fail('legacy context must not reach auth/business'));
    assert.equal(denial.status, 403);
    assert.equal(denial.body.error, 'Native company membership required');
    assert.equal(headers['Cache-Control'], 'no-store');
  }
  const headers = {};
  let next = 0;
  nativeV1ActorOnly({isTeamMember:false}, {setHeader:(k,v)=>{headers[k]=v;}}, () => next++);
  assert.equal(next, 1);
  assert.equal(headers['Cache-Control'], 'no-store');
});

test('native actor guard is mounted before OpenAPI, held quotes and all internal v1 resource authentication', () => {
  const source = readFileSync(new URL('../../server/api/v1/index.ts', import.meta.url), 'utf8');
  const guard = source.indexOf('app.use(API_V1_PREFIX, nativeV1ActorOnly);');
  assert.ok(guard > 0);
  for (const mount of ['app.get(API_V1_OPENAPI_PATH, deps.authenticate', 'mountV1QuoteHold(app, deps);', 'mountV1Routes(app, V1_ROUTES, deps);']) {
    assert.ok(source.indexOf(mount) > guard, mount);
  }
});
