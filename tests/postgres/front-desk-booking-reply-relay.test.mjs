import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { bookingPath, createBookingReplyRelay } from './support/front-desk-booking-reply-relay.mjs';

test('test relay forwards exact bytes, drops one observed success and preserves denial', async (t) => {
  const observed = [];
  const response = Buffer.from('{"booking":{"id":"synthetic-booking"}}');
  const receiver = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    observed.push({ method: req.method, url: req.url, request: Buffer.concat(chunks), nonce: req.headers['x-tzfd-nonce'] });
    const allowed = observed.length !== 3;
    res.writeHead(allowed ? 200 : 401, { 'content-type': 'application/json', 'x-tzfd-signature': 'synthetic-marker' });
    res.end(allowed ? response : Buffer.from('{"error":"denied"}'));
  });
  t.after(() => new Promise(resolve => { receiver.close(resolve); receiver.closeAllConnections(); }));
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');

  const exactBody = Buffer.from('{"idempotency_key":"ordinary-fixture","name":"Tést"}\n');
  const relay = createBookingReplyRelay(`http://127.0.0.1:${receiver.address().port}${bookingPath}`, { dropFirstConfirmedReply: true });
  const attempt = nonce => relay(exactBody, { 'content-type': 'application/json', 'x-tzfd-nonce': nonce });
  const lost = await attempt('synthetic-first');
  assert.equal(observed.length, 1);
  assert.deepEqual([lost.upstreamStatus, lost.status, lost.body.length], [200, 503, 0]);
  const retry = await attempt('synthetic-retry');
  assert.deepEqual([retry.status, retry.headers['x-tzfd-signature'], retry.body], [200, 'synthetic-marker', response]);
  const denied = await attempt('synthetic-denied');
  assert.deepEqual([denied.upstreamStatus, denied.status, denied.body.toString()], [401, 401, '{"error":"denied"}']);
  assert.deepEqual(observed.map(x => [x.method, x.url, x.request]), Array.from({ length: 3 }, () => ['POST', bookingPath, exactBody]));
  assert.deepEqual(observed.map(x => x.nonce), ['synthetic-first', 'synthetic-retry', 'synthetic-denied']);
});

test('test relay refuses other destinations without a request', () => {
  for (const target of [
    'https://example.test/api/tzfd/v1/bookings',
    'http://127.0.0.2:8080/api/tzfd/v1/bookings',
    'http://127.0.0.1:8080/api/tzfd/v1/other',
    'http://127.0.0.1:8080/api/tzfd/v1/bookings?a=1',
  ]) assert.throws(() => createBookingReplyRelay(target), /disposable loopback/);
});
