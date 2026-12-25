// The held resource must never run quote or paid-plan work. No database, grants, provider or server mount.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mountV1QuoteHold, V1_QUOTE_HOLD_PATHS } from '../../server/api/v1/quote-hold.ts';

test('exact held v1 quote paths return a generic no-store 503 before any business work', () => {
  const calls = [];
  const auth = () => {};
  const rate = () => {};
  mountV1QuoteHold({ all: (...args) => calls.push(args) }, {
    authenticate: auth, rateLimit: rate,
    get transact() { throw new Error('No tenant transaction for held quotes'); },
    get paidPlan() { throw new Error('No paid-plan work for held quotes'); },
  });
  assert.deepEqual([...V1_QUOTE_HOLD_PATHS], [
    '/api/v1/quotes', '/api/v1/quotes/:quoteId',
    '/api/v1/quotes/:quoteId/status', '/api/v1/quotes/:quoteId/reissue', '/api/v1/quotes/:quoteId/job',
  ]);
  assert.deepEqual(calls.map(([path]) => path), V1_QUOTE_HOLD_PATHS);
  for (const [, authenticate, rateLimit, deny] of calls) {
    assert.equal(authenticate, auth); assert.equal(rateLimit, rate);
    const headers = {}, response = {statusCode: 0, body: null};
    deny({}, {
      setHeader: (key, value) => { headers[key] = value; },
      status: code => ({ json: body => { response.statusCode = code; response.body = body; } }),
    });
    assert.equal(response.statusCode, 503);
    assert.equal(response.body.code, 'QUOTES_UNAVAILABLE');
    assert.equal(headers['Cache-Control'], 'no-store');
    assert.equal(Object.hasOwn(response.body, 'data'), false);
  }
});

test('only the held handler is wired and the OpenAPI copy excludes all quote routes', () => {
  const source = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const routes = source('../../server/api/v1/routes.ts');
  assert.doesNotMatch(routes, /from ['"]\.\/resources\/quotes\.ts['"]|\.\.\.quoteRoutes\b/);
  const index = source('../../server/api/v1/index.ts');
  assert.ok(index.includes('mountV1QuoteHold(app, deps);'));
  assert.ok(index.indexOf('mountV1QuoteHold(app, deps);') < index.indexOf('mountV1Routes(app, V1_ROUTES, deps);'));
  const doc = JSON.parse(source('../../docs/api/openapi-v1.json'));
  assert.equal(Object.keys(doc.paths).filter(path => path === '/api/v1/quotes' || path.startsWith('/api/v1/quotes/')).length, 0);
  assert.ok(doc.paths['/api/v1/bookings/{bookingId}']);
  assert.ok(doc.paths['/api/v1/services']);
});

test('v1 invoice creation remains unmounted until quote and immutable receipt gates are reviewed',()=>{
 const source=path=>readFileSync(new URL(path,import.meta.url),'utf8');
 const doc=JSON.parse(source('../../docs/api/openapi-v1.json'));
 assert.ok(doc.paths['/api/v1/invoices']?.get);assert.equal(Object.hasOwn(doc.paths['/api/v1/invoices'],'post'),false);
 const invoices=source('../../server/api/v1/resources/invoices.ts');
 assert.doesNotMatch(invoices,/\boperationId:\s*['"]createInvoice['"]|\bcreateServiceInvoice\b/);
});

test('v1 bookings remain read-only while booking receipt authority is held', () => {
  const source = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const routes = source('../../server/api/v1/routes.ts');
  assert.doesNotMatch(routes, /booking-writes\.ts|\.\.\.bookingWriteRoutes\b/);
  const doc = JSON.parse(source('../../docs/api/openapi-v1.json'));
  const paths = Object.fromEntries(Object.entries(doc.paths)
    .filter(([path]) => path.startsWith('/api/v1/bookings') || path.startsWith('/api/v1/calendars'))
    .map(([path, methods]) => [path, Object.keys(methods)]));
  assert.deepEqual(paths, {
    '/api/v1/calendars': ['get'],
    '/api/v1/calendars/{calendarId}/availability': ['get'],
    '/api/v1/calendars/{calendarId}/bookings': ['get'],
    '/api/v1/bookings/{bookingId}': ['get'],
  });
});
