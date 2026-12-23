import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// checkUserActive(storage) returns the middleware. Passing the factory itself as a handler
// never calls next(), so every academy request would hang.
test('academy routes get the active-user middleware, not its factory', () => {
  const routes = readFileSync(new URL('../../server/routes.ts', import.meta.url), 'utf8');
  const block = routes.slice(routes.indexOf('registerAcademyContentRoutes(app'), routes.indexOf('registerAcademyContentRoutes(app') + 300);
  assert.match(block, /activeUser: routeContext\.checkUserActive\(routeContext\.storage\)/);
  assert.doesNotMatch(block, /activeUser: routeContext\.checkUserActive,/);
});
