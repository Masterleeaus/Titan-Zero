import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {withTenant} from '../../server/infrastructure/database/tenant-context.ts';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {createServiceInvoice,changeServiceInvoice} from '../../server/modules/business/service-invoice-store.mjs';
import {findMissingJobInvoice} from '../../server/modules/business/job-invoice-exception.mjs';

const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
test('missing invoice candidate uses committed canonical state, grace and tenant scope',{skip:enabled?false:'requires disposable PostgreSQL'},async()=>{
  const scratch=await createScratchDatabase();
  const db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url});
  await db.connect();
  try {
    await ensureRestrictedRole(db);
    await db.query('CREATE TABLE companies(id uuid PRIMARY KEY,name text NOT NULL)');
    await db.query("INSERT INTO companies VALUES($1,'A'),($2,'B')",[A,B]);
    for(const m of ['0044_clients_properties','0047_quote_job_foundation','0048_service_invoices','0097_service_invoice_payment_reversals']) await db.query(readMigration(m));
    const c=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer') RETURNING id",[A])).rows[0].id;
    const q=(await db.query("INSERT INTO estimates(company_id,client_id,subtotal_cents,tax_cents,total_cents,currency) VALUES($1,$2,10000,1000,11000,'AUD') RETURNING id",[A,c])).rows[0].id;
    const j=(await db.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,'Clean','draft',11000,'AUD') RETURNING id",[A,c])).rows[0].id;
    const scope=(company,fn)=>withTenant(pool,company,fn,{appRole:'desk_app'});
    const check=(tenant=A,company=A,grace=60)=>scope(tenant,t=>findMissingJobInvoice(t,company,j,grace));
    assert.equal(await check(),null);
    await db.query("UPDATE estimates SET status='sent' WHERE id=$1",[q]);
    await db.query("UPDATE estimates SET status='approved' WHERE id=$1",[q]);
    await db.query('UPDATE estimates SET work_order_id=$2 WHERE id=$1',[q,j]);
    await db.query("UPDATE work_orders SET status='completed',completed_at=now() WHERE id=$1",[j]);
    assert.equal(await check(),null);
    await db.query("UPDATE work_orders SET completed_at=now()-interval '2 hours' WHERE id=$1",[j]);
    const candidate=await check();
    assert.equal(candidate?.jobId,j);
    assert.equal(candidate.companyId,A);
    assert.equal(candidate.reason,'completed_job_missing_invoice');
    assert.equal((await check(A,A,30)).effectKey,candidate.effectKey);
    assert.equal(await check(A,A,180),null);
    assert.equal(await check(B,B),null);
    assert.equal(await check(B,A),null);
    assert.equal(await check(A,B),null);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoices')).rows[0].n,0);
    // An uncommitted invoice suppresses the candidate in its transaction only.
    await assert.rejects(scope(A,async t=>{
      await createServiceInvoice(t,A,q);
      assert.equal(await findMissingJobInvoice(t,A,j,60),null);
      throw Error('intentional rollback');
    }),/intentional rollback/);
    assert.equal((await check()).effectKey,candidate.effectKey);
    const created=await scope(A,t=>createServiceInvoice(t,A,q));
    assert.equal(created.created,true);
    assert.equal(await check(),null);
    await scope(A,t=>changeServiceInvoice(t,A,created.invoice.id,'void'));
    assert.equal(await check(),null,'void invoice still exists: never request a replacement automatically');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoices')).rows[0].n,1);
  } finally {
    await pool.end();await db.end();await scratch.drop();
  }
});
