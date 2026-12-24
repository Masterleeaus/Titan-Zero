// Internal API v1 (#1407) customers and properties scenario; run by tenant-postgres-api-v1-customers.test.mjs through tsx.
import assert from 'node:assert/strict';
import { A, B, startApiV1 } from './api-v1-fixture.mjs';
import { readMigration } from './tenancy-migration-chain.mjs';

const { db, call, token, owner, admin, member, other, key, close } = await startApiV1();
try {
  // The safe migration runner can reapply, and inherited default grants must not broaden authority.
  const migration = '0099_api_v1_customer_idempotency_receipts';
  await db.query(readMigration(migration,'down'));
  await db.query('ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO desk_app');
  try {
    await db.query(readMigration(migration));
    await db.query(readMigration(migration));
  } finally { await db.query('ALTER DEFAULT PRIVILEGES REVOKE ALL ON TABLES FROM desk_app'); }
  const grants=(await db.query(`SELECT has_table_privilege('desk_app','public.api_v1_customer_creation_receipts','SELECT') AS can_select,
    has_table_privilege('desk_app','public.api_v1_customer_creation_receipts','INSERT') AS can_insert,
    has_table_privilege('desk_app','public.api_v1_customer_creation_receipts','UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS broad,
    relforcerowsecurity AS forced FROM pg_class WHERE oid='public.api_v1_customer_creation_receipts'::regclass`)).rows[0];
  assert.deepEqual(grants,{can_select:true,can_insert:true,broad:false,forced:true});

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
  assert.equal(read.body.data.propertiesNextCursor, null);
  assert.deepEqual((await call('GET', `/customers/${k}/properties`, member)).body.data.map(p => p.id), [pk]);
  const patched = await call('PATCH', `/customers/${k}/properties/${pk}`, member, { notes: 'Side gate code with owner' });
  assert.equal(patched.body.data.notes, 'Side gate code with owner');
  for (const body of [{address:'1 Test Street',city:'Melbourne'}, {address:'1 Test Street',city:'Melbourne',notes:'Side gate code with owner'}]) {
    const refused=await call('POST', `/customers/${k}/properties`, member, body, {'Idempotency-Key':pk});
    assert.deepEqual([refused.status,refused.body.code],[409,'IDEMPOTENCY_KEY_REUSED']);
  }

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
  for (const body of [{ address: '1 Test Street', city: 'Melbourne' }, { address: '2 Other Road' }]) {
    const retry = await call('POST', `/customers/${k}/properties`, member, body, { 'Idempotency-Key': pk });
    assert.deepEqual([retry.status, retry.body.code], [409, 'IDEMPOTENCY_KEY_REUSED']);
  }
  assert.deepEqual((await call('GET', `/customers/${k}/properties`, member)).body.data, []);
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
  for (const body of [{ name: 'Jo Smith', email: 'jo@example.test', phone: '0400 000 000' }, { name: 'Jo Smith' }]) {
    const retry = await call('POST', '/customers', member, body, { 'Idempotency-Key': k });
    assert.deepEqual([retry.status, retry.body.code], [409, 'IDEMPOTENCY_KEY_REUSED']);
  }
  assert.equal((await call('GET', `/customers/${k}`, owner)).status, 404);
  const actions = (await db.query("SELECT action FROM audit_logs WHERE company_id=$1 AND resource_id IN ($2,$3) ORDER BY created_at", [A, k, pk])).rows.map(r => r.action);
  assert.deepEqual(actions, ['client.create', 'property.create', 'property.update', 'client.update', 'property.delete', 'client.delete']);

  // Customer detail and child GETs bound SQL rows; stable ordering and isolation.
  const paging = (await call('POST', '/customers', owner, { name: 'Paging' }, { 'Idempotency-Key': key() })).body.data;
  await db.query(`INSERT INTO properties(company_id,client_id,address,updated_at) SELECT $1,$2,'Property ' || n, now() - n * interval '1 second' FROM generate_series(1,101) AS n`, [A, paging.id]);
  await db.query("INSERT INTO properties(company_id,client_id,address) VALUES($1,$2,'Foreign property')", [B, beta.id]);
  const child1 = await call('GET', `/customers/${paging.id}/properties?limit=2`, member);
  assert.equal(child1.status, 200);
  assert.deepEqual(child1.body.data.map(p => p.address), ['Property 1', 'Property 2']); assert.ok(child1.body.nextCursor);
  const child2 = await call('GET', `/customers/${paging.id}/properties?limit=2&cursor=${child1.body.nextCursor}`, member);
  assert.equal(child2.status, 200);
  assert.deepEqual(child2.body.data.map(p => p.address), ['Property 3', 'Property 4']);
  const detail = await call('GET', `/customers/${paging.id}`, member);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.properties.length, 100);
  assert.ok(detail.body.data.propertiesNextCursor);
  assert.deepEqual(detail.body.data.properties.map(p => p.address), Array.from({length:100}, (_,i) => `Property ${i+1}`));
  const tail = await call('GET', `/customers/${paging.id}/properties?limit=100&cursor=${detail.body.data.propertiesNextCursor}`, member);
  assert.equal(tail.status, 200);
  assert.deepEqual(tail.body.data.map(p => p.address), ['Property 101']); assert.equal(tail.body.nextCursor, null);
  assert.equal((await call('GET', `/customers/${paging.id}/properties?limit=2`, other)).status, 404);

  // A child created by a real API call cannot be recreated after its parent's cascade delete.
  const cascadeKey = key();
  const child = await call('POST', `/customers/${paging.id}/properties`, member, { address: 'Cascade property' }, {'Idempotency-Key': cascadeKey});
  assert.equal(child.status, 200);
  assert.equal((await call('DELETE', `/customers/${paging.id}`, owner)).status, 200);
  const missingParent=await call('POST', `/customers/${paging.id}/properties`, member, {address:'Cascade property'}, {'Idempotency-Key':cascadeKey});
  assert.equal(missingParent.status,404);
  const replacement = (await call('POST', '/customers', owner, {name: 'Replacement'}, {'Idempotency-Key': key()})).body.data;
  const cascadeRetry = await call('POST', `/customers/${replacement.id}/properties`, member, {address: 'Cascade property'}, {'Idempotency-Key': cascadeKey});
  assert.deepEqual([cascadeRetry.status, cascadeRetry.body.code], [409, 'IDEMPOTENCY_KEY_REUSED']);
  assert.deepEqual((await call('GET', `/customers/${replacement.id}/properties`, member)).body.data, []);
  const concurrentPropertyKey=key(), propertyInput={address:'Concurrent property'};
  const concurrentProperty=await Promise.all([
    call('POST',`/customers/${replacement.id}/properties`,member,propertyInput,{'Idempotency-Key':concurrentPropertyKey}),
    call('POST',`/customers/${replacement.id}/properties`,member,propertyInput,{'Idempotency-Key':concurrentPropertyKey}),
  ]);
  assert.deepEqual(concurrentProperty.map(r=>r.status),[200,200]);
  assert.deepEqual(concurrentProperty[0].body.data,concurrentProperty[1].body.data);
  assert.deepEqual((await db.query('SELECT action FROM audit_logs WHERE company_id=$1 AND resource_id=$2',[A,concurrentPropertyKey])).rows.map(r=>r.action),['property.create']);
  assert.deepEqual((await db.query('SELECT action FROM audit_logs WHERE company_id=$1 AND resource_id=$2', [A,cascadeKey])).rows.map(r=>r.action), ['property.create']);

  // Concurrent exact retries create only once; neither original nor edited payload can replay after edit.
  const editedKey=key(), original={name:'Immutable retry input'};
  const concurrent=await Promise.all([
    call('POST','/customers',member,original,{'Idempotency-Key':editedKey}),
    call('POST','/customers',member,original,{'Idempotency-Key':editedKey}),
  ]);
  assert.deepEqual(concurrent.map(r=>r.status),[200,200]); assert.deepEqual(concurrent[0].body.data,concurrent[1].body.data);
  assert.equal((await call('PATCH',`/customers/${editedKey}`,member,{name:'Edited customer'})).status,200);
  for (const body of [original,{name:'Edited customer'}]) {
    const refused=await call('POST','/customers',member,body,{'Idempotency-Key':editedKey});
    assert.deepEqual([refused.status,refused.body.code],[409,'IDEMPOTENCY_KEY_REUSED']);
  }
  assert.equal((await call('GET',`/customers/${editedKey}`,member)).body.data.name,'Edited customer');
  assert.deepEqual((await db.query('SELECT action FROM audit_logs WHERE company_id=$1 AND resource_id=$2 ORDER BY created_at',[A,editedKey])).rows.map(r=>r.action),['client.create','client.update']);
  const receipts=(await db.query('SELECT resource_type,idempotency_key,request_hash FROM public.api_v1_customer_creation_receipts WHERE company_id=$1 AND idempotency_key IN($2,$3,$4,$5)',[A,k,pk,cascadeKey,editedKey])).rows;
  assert.equal(receipts.length,4); assert.ok(receipts.every(r=>/^[0-9a-f]{64}$/.test(r.request_hash)));

  // Even purging audit history in this disposable fixture cannot resurrect deleted records.
  await db.query('DELETE FROM audit_logs WHERE company_id=$1 AND resource_id IN($2,$3)',[A,k,pk]);
  const retired=await call('POST','/customers',member,{name:'Jo Smith',email:'jo@example.test',phone:'0400 000 000'},{'Idempotency-Key':k});
  assert.deepEqual([retired.status,retired.body.code],[409,'IDEMPOTENCY_KEY_REUSED']);
  assert.equal((await call('GET',`/customers/${k}`,member)).status,404);
  // A different tenant has an independent receipt namespace; the globally unique live UUID was freed by deletion.
  const betaReuse=await call('POST','/customers',other,{name:'Beta independent key reuse'},{'Idempotency-Key':k});
  assert.equal(betaReuse.status,200);
  assert.equal(betaReuse.body.data.companyId,B);
  assert.equal((await call('GET',`/customers/${k}`,member)).status,404);
  const alphaStillRetired=await call('POST','/customers',member,{name:'Jo Smith',email:'jo@example.test',phone:'0400 000 000'},{'Idempotency-Key':k});
  assert.deepEqual([alphaStillRetired.status,alphaStillRetired.body.code],[409,'IDEMPOTENCY_KEY_REUSED']);

  // Direct restricted-role checks verify receipt tenant RLS and lack of DELETE authority.
  await db.query('BEGIN');
  try {
    await db.query('SET LOCAL ROLE desk_app');
    await db.query("SELECT set_config('app.company_id',$1,true)",[B]);
    assert.equal((await db.query('SELECT idempotency_key FROM public.api_v1_customer_creation_receipts WHERE company_id=$1',[A])).rowCount,0);
    await assert.rejects(db.query("INSERT INTO public.api_v1_customer_creation_receipts(company_id,resource_type,idempotency_key,request_hash) VALUES($1,'client',$2,repeat('a',64))",[A,key()]),e=>e.code==='42501');
  } finally { await db.query('ROLLBACK'); }
  await db.query('BEGIN');
  try {
    await db.query('SET LOCAL ROLE desk_app');
    await db.query("SELECT set_config('app.company_id',$1,true)",[B]);
    await assert.rejects(db.query('DELETE FROM public.api_v1_customer_creation_receipts WHERE company_id=$1',[B]),e=>e.code==='42501');
  } finally { await db.query('ROLLBACK'); }

  // A reapply retains the receipts; rollback refuses to destroy even tombstones.
  await db.query(readMigration(migration));
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.api_v1_customer_creation_receipts WHERE company_id=$1 AND idempotency_key=$2',[A,k])).rows[0].n,1);
  await assert.rejects(db.query(readMigration(migration,'down')),e=>e.code==='55000');
  await db.query('ROLLBACK');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.api_v1_customer_creation_receipts WHERE company_id=$1 AND idempotency_key=$2',[A,k])).rows[0].n,1);
} finally { await close(); }
console.log('API_V1_CUSTOMERS_OK');
