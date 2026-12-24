import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('all Front Desk company admin routes require current native owner/admin membership', () => {
  const source = readFileSync(new URL('../../server/routes/core/front-desk-routes.ts', import.meta.url), 'utf8');
  assert.match(source, /const requireAdmin = customerAccess\(pool, true\)/);
  assert.doesNotMatch(source, /requireRole\(["']admin["']\)/);
  const routes = [
    ['get', 'FRONT_DESK_CONNECTIONS_PATH'],
    ['post', 'FRONT_DESK_CONNECTIONS_PATH'],
    ['get', 'FRONT_DESK_AI_USAGE_PATH'],
    ['post', '${FRONT_DESK_CONNECTIONS_PATH}/:id/pairing-code'],
    ['delete', '${FRONT_DESK_CONNECTIONS_PATH}/:id'],
    ['get', '${FRONT_DESK_CONNECTIONS_PATH}/:id/paid-grant'],
    ['put', '${FRONT_DESK_CONNECTIONS_PATH}/:id/paid-grant'],
  ];
  for (const [method, path] of routes) {
    const expression = path.startsWith('$') ? '`' + path + '`' : path;
    assert.ok(source.includes('app.' + method + '(' + expression + ', authenticateToken, companyScope, requireAdmin, apiRateLimiter,'), method + ' ' + path);
  }
});

test('paid grant writes use observed revision and scoped fresh client evidence',()=>{
 const store=readFileSync(new URL('../../server/infrastructure/front-desk/paid-grant-store.ts',import.meta.url),'utf8');
 const routes=readFileSync(new URL('../../server/routes/core/front-desk-routes.ts',import.meta.url),'utf8');
 const ui=readFileSync(new URL('../../client/src/components/settings/FrontDeskConnections.tsx',import.meta.url),'utf8');
 assert.ok(store.includes('AND ${revision}=$6'));
 assert.ok(store.includes('paid_grant_updated_at+interval'));
 assert.ok(routes.includes('res.status(409).json({ error: "grant_changed" })'));
 assert.ok(ui.includes('expectedCompanyId:scope.companyId,expectedActorId:scope.actorId'));
 assert.ok(ui.includes('scope.companyId,scope.actorId,connection.id,connection.pairedAt'));
 const receipt=readFileSync(new URL('../../client/src/lib/front-desk-paid-grant.ts',import.meta.url),'utf8');
 assert.ok(receipt.includes('grant.pairedAt!==pairedAt'));
 assert.ok(receipt.includes('value.companyId!==companyId||value.actorId!==actorId||value.connectionId!==connectionId'));
 assert.ok(ui.includes('verifyPaidGrantSave'));
 assert.ok(ui.includes('reloadRequired'));
 assert.ok(ui.includes('grant.isFetchedAfterMount'));
 assert.ok(ui.includes('revision:value.revision'));
});
