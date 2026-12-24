// Internal API v1 (#1407) customers and properties scenario; run by tenant-postgres-api-v1-customers.test.mjs through tsx.
import assert from 'node:assert/strict';
import { A, B, startApiV1 } from './api-v1-fixture.mjs';

const { db, call, token, owner, admin, member, other, key, close } = await startApiV1();
try {
  // Sign-in and roles: members may read, create and edit customers; only owners and admins delete.
  assert.equal((await call('GET', '/customers')).status, 401);
  assert.equal((await call('GET', '/customers', token('a-owner', B))).status, 403);
  const k = key();
  const created = await call('POST', '/customers', member, { name: '  Jo Smith ', email: 'jo@example.test', phone: '0400 000 000' }, { 'Idempotency-Key': k });
  assert.equal(created.status, 200);
  assert.deepEqual([created.body.data.id, created.body.data.companyId, created.body.data.name], [k, A, 'Jo Smith']);
  const replay = await call('POST', '/customers', member, { name: 'Jo Smith', email: 'jo@example.test', phone: '0400 000 000' }, { 'Idempotency-Key': k });
  assert.deepEqual(replay.body.data, created.body.data, 'an exact retry returns the same customer');
  assert.equal((await call('POST', '/customers', member, { name: 'Someone else' }, { 'Idempotency-Key': k })).body.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal((await call('POST', '/customers', member, { name: 'No key' })).body.code, 'IDEMPOTENCY_KEY_REQUIRED');
  assert.equal((await call('POST', '/customers', member, { name: 'X', companyId: B }, { 'Idempotency-Key': key() })).body.code, 'INVALID_REQUEST', 'a company id in the body is refused, never used');
  assert.deepEqual((await db.query("SELECT action,resource_id,user_id FROM audit_logs WHERE company_id=$1 ORDER BY created_at", [A])).rows.map(r => [r.action, r.resource_id, r.user_id]), [['client.create', k, 'a-member']]);

  for (const name of ['Ann Lee', 'Bo Chen', 'Cy Park']) assert.equal((await call('POST', '/customers', admin, { name }, { 'Idempotency-Key': key() })).status, 200);
  const beta = (await call('POST', '/customers', other, { name: 'Beta Customer' }, { 'Idempotency-Key': key() })).body.data;

  // Cursor list over Alpha's four customers only; search escapes wildcards.
  const page1 = await call('GET', '/customers?limit=3', member);
  assert.equal(page1.body.data.length, 3); assert.ok(page1.body.nextCursor);
  const page2 = await call('GET', `/customers?limit=3&cursor=${page1.body.nextCursor}`, member);
  assert.equal(page2.body.data.length, 1); assert.equal(page2.body.nextCursor, null);
  const all = [...page1.body.data, ...page2.body.data].map(c => c.name).sort();
  assert.deepEqual(all, ['Ann Lee', 'Bo Chen', 'Cy Park', 'Jo Smith']);
  assert.deepEqual((await call('GET', '/customers?search=smith', member)).body.data.map(c => c.id), [k]);
  assert.deepEqual((await call('GET', '/customers?search=%25', member)).body.data, [], 'a % in the search is literal');
  assert.deepEqual((await call('GET', '/customers', other)).body.data.map(c => c.id), [beta.id]);

  // Properties, with idempotent create under the customer.
  const pk = key();
  const property = await call('POST', `/customers/${k}/properties`, member, { address: '1 Test Street', city: 'Melbourne' }, { 'Idempotency-Key': pk });
  assert.equal(property.status, 200); assert.equal(property.body.data.id, pk); assert.equal(property.body.data.clientId, k);
  assert.deepEqual((await call('POST', `/customers/${k}/properties`, member, { address: '1 Test Street', city: 'Melbourne' }, { 'Idempotency-Key': pk })).body.data, property.body.data);
  assert.equal((await call('POST', `/customers/${k}/properties`, member, { address: '2 Other Road' }, { 'Idempotency-Key': pk })).body.code, 'IDEMPOTENCY_KEY_REUSED');
  const read = await call('GET', `/customers/${k}`, member);
  assert.deepEqual(read.body.data.properties.map(p => p.id), [pk]);
  assert.deepEqual((await call('GET', `/customers/${k}/properties`, member)).body.data.map(p => p.id), [pk]);
  const patched = await call('PATCH', `/customers/${k}/properties/${pk}`, member, { notes: 'Side gate code with owner' });
  assert.equal(patched.body.data.notes, 'Side gate code with owner');

  // Two-business isolation by id: Beta can't read, change, add to or delete Alpha's records, nor claim its ids.
  for (const [method, path, body] of [['GET', `/customers/${k}`], ['PATCH', `/customers/${k}`, { name: 'Taken' }], ['DELETE', `/customers/${k}`], ['GET', `/customers/${k}/properties`], ['PATCH', `/customers/${k}/properties/${pk}`, { notes: 'x' }], ['DELETE', `/customers/${k}/properties/${pk}`]])
    assert.equal((await call(method, path, other, body)).status, 404, `${method} ${path} from Beta`);
  assert.equal((await call('POST', `/customers/${k}/properties`, other, { address: 'Sneaky' }, { 'Idempotency-Key': key() })).status, 404);
  assert.equal((await call('POST', '/customers', other, { name: 'Jo Smith', email: 'jo@example.test', phone: '0400 000 000' }, { 'Idempotency-Key': k })).status, 409, 'Alpha\'s id cannot be claimed by Beta');
  assert.equal((await call('GET', `/customers/${beta.id}`, member)).status, 404);
  assert.equal((await db.query('SELECT name FROM clients WHERE id=$1', [k])).rows[0].name, 'Jo Smith');

  // Editing and deleting.
  const renamed = await call('PATCH', `/customers/${k}`, member, { phone: '' });
  assert.equal(renamed.body.data.phone, null, 'an empty string clears a field');
  assert.equal((await call('PATCH', `/customers/${k}`, member, {})).body.code, 'INVALID_REQUEST');
  assert.equal((await call('DELETE', `/customers/${k}/properties/${pk}`, member)).status, 403, 'members cannot delete');
  assert.deepEqual((await call('DELETE', `/customers/${k}/properties/${pk}`, admin)).body.data, { id: pk, deleted: true });
  assert.equal((await call('DELETE', `/customers/${k}`, member)).status, 403);
  // A customer with linked work is kept and the refusal says why.
  const linked = (await call('POST', '/customers', owner, { name: 'Has work' }, { 'Idempotency-Key': key() })).body.data;
  await db.query("INSERT INTO work_orders(company_id,client_id,title) VALUES($1,$2,'Regular clean')", [A, linked.id]).catch(async () => {
    await db.query("INSERT INTO quotes(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,'Quote','sent',100,'AUD')", [A, linked.id]);
  });
  const blocked = await call('DELETE', `/customers/${linked.id}`, owner);
  assert.deepEqual([blocked.status, blocked.body.code], [409, 'IN_USE']);
  assert.deepEqual((await call('DELETE', `/customers/${k}`, owner)).body.data, { id: k, deleted: true });
  assert.equal((await call('GET', `/customers/${k}`, owner)).status, 404);
  const actions = (await db.query("SELECT action FROM audit_logs WHERE company_id=$1 AND resource_id IN ($2,$3) ORDER BY created_at", [A, k, pk])).rows.map(r => r.action);
  assert.deepEqual(actions, ['client.create', 'property.create', 'property.update', 'client.update', 'property.delete', 'client.delete']);
} finally { await close(); }
console.log('API_V1_CUSTOMERS_OK');
