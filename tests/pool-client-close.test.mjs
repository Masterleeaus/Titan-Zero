import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import pg from 'pg';
import { observePoolClientClosure } from './postgres/support/pool-client-close.mjs';

// Real pg-pool lifecycle with a fake client: no database or network connection.
class DelayedClient extends EventEmitter {
  constructor() {
    super();
    this.closed = false;
    this.endRequested = false;
  }
  connect(callback) { queueMicrotask(() => callback(null)); }
  end(callback) {
    this.endRequested = true;
    this.endCallback = callback;
  }
  finishClose() {
    assert.equal(this.endRequested, true);
    this.closed = true;
    this.emit('end');
    this.endCallback?.();
  }
  ref() {}
  unref() {}
}

function makePool(max = 2) {
  return new pg.Pool({ Client: DelayedClient, max, idleTimeoutMillis: 0 });
}

async function idleClients(pool, count) {
  const clients = await Promise.all(Array.from({ length: count }, () => pool.connect()));
  for (const client of clients) client.release();
  return clients;
}

test('pg-pool end alone can complete before the physical close, making early database drop unsafe', async () => {
  const pool = makePool(1);
  const [client] = await idleClients(pool, 1);
  await pool.end();
  assert.equal(client.endRequested, true);
  assert.equal(client.closed, false);
  assert.throws(() => assert.equal(client.closed, true), { name: 'AssertionError' });
  client.finishClose();
});

test('observed close waits for every client before disposable database drop', async () => {
  const pool = makePool();
  const closePool = observePoolClientClosure(pool);
  const clients = await idleClients(pool, 2);
  let dropped = false;
  const closing = (async () => { await closePool(); dropped = true; })();
  assert.ok(clients.every((client) => client.endRequested));
  assert.equal(dropped, false);
  clients[0].finishClose();
  await Promise.resolve();
  assert.equal(dropped, false);
  clients[1].finishClose();
  await closing;
  assert.equal(dropped, true);
  assert.ok(clients.every((client) => client.closed));
});

test('observed close times out without dropping a database or suppressing pool errors', async () => {
  const pool = makePool(1);
  const closePool = observePoolClientClosure(pool);
  const [client] = await idleClients(pool, 1);
  let dropped = false;
  await assert.rejects(async () => { await closePool(20); dropped = true; }, /Timed out waiting/);
  assert.equal(dropped, false);
  assert.equal(pool.listenerCount('error'), 0);
  assert.throws(() => pool.emit('error', new Error('genuine pool error')), /genuine pool error/);
  client.finishClose();
});

test('a genuine pool end rejection remains visible and prevents database drop', async () => {
  const pool = new EventEmitter();
  pool.end = async () => { throw new Error('genuine pool end failure'); };
  const closePool = observePoolClientClosure(pool);
  let dropped = false;
  await assert.rejects(async () => { await closePool(); dropped = true; }, /genuine pool end failure/);
  assert.equal(dropped, false);
  assert.equal(pool.listenerCount('error'), 0);
});

test('an observed pool with no connections closes normally', async () => {
  const pool = makePool();
  const closePool = observePoolClientClosure(pool);
  await closePool();
  assert.equal(pool.totalCount, 0);
});
