// Mounted owner settings and invoice snapshot acceptance on disposable PostgreSQL only.
import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './tenancy-migration-chain.mjs';
import {seedPaidPlan} from './paid-plan-fixture.mjs';

assert.ok(enabled,'Disposable PostgreSQL opt-in required');
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',FIELD='33333333-3333-4333-8333-333333333333';
const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url});
let server,pool,authPool;
try{
 await db.connect();await ensureRestrictedRole(db);
 await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
  CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,
   action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
 for(const migration of ['0010c_chatbot','0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties',
  '0046_business_services','0047_quote_job_foundation','0048_service_invoices','0097_service_invoice_payment_reversals','0049_job_visits','0050_business_api_authority','0077_company_ai_monthly_budget','0051_quote_price_snapshots','0078_service_payment_methods'])
  await db.query(readMigration(migration));
 await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
 await db.query("INSERT INTO users(id) VALUES('a-owner'),('a-admin'),('a-member'),('b-owner'),($1)",[FIELD]);
 await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('a-owner',$1,'owner'),('a-admin',$1,'admin'),('a-member',$1,'member'),('b-owner',$2,'owner'),($3,$1,'member')",[A,B,FIELD]);
 // Quotes and invoices are paid features; both test companies hold a current paid plan.
 await seedPaidPlan(db,A,'a-owner');await seedPaidPlan(db,B,'b-owner');
 const customer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer A') RETURNING id",[A])).rows[0].id;
 const job=(await db.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,'Completed job','draft',16500,'AUD') RETURNING id",[A,customer])).rows[0].id;
 const quote=(await db.query("INSERT INTO estimates(company_id,client_id,currency,subtotal_cents,tax_cents,total_cents) VALUES($1,$2,'AUD',15000,1500,16500) RETURNING id",[A,customer])).rows[0].id;
 await db.query("UPDATE estimates SET status='sent' WHERE id=$1",[quote]);
 await db.query("UPDATE estimates SET status='approved' WHERE id=$1",[quote]);
 await db.query("UPDATE estimates SET work_order_id=$2 WHERE id=$1",[quote,job]);
 await db.query("UPDATE work_orders SET status='scheduled' WHERE id=$1",[job]);
 await db.query("UPDATE work_orders SET status='in_progress' WHERE id=$1",[job]);
 const visit=(await db.query("INSERT INTO visits(company_id,work_order_id,assigned_user_id,scheduled_start,scheduled_end) VALUES($1,$2,$3,now(),now()+interval '1 hour') RETURNING id",[A,job,FIELD])).rows[0].id;
 await db.query("UPDATE visits SET status='arrived',arrived_at=now() WHERE id=$1",[visit]);
 await db.query("UPDATE visits SET status='in_progress' WHERE id=$1",[visit]);
 await db.query("UPDATE visits SET status='completed',completed_at=now(),tech_notes='Synthetic completion evidence' WHERE id=$1",[visit]);
 await db.query("UPDATE work_orders SET status='completed',completed_at=now() WHERE id=$1",[job]);
 process.env.DATABASE_URL=scratch.url;delete process.env.AUTH_DATABASE_URL;delete process.env.AUTH_SECRETS_ISOLATED;
 process.env.NODE_ENV='test';process.env.JWT_SECRET='disposable-payment-methods-test-secret';process.env.DESK_APP_DB_ROLE='desk_app';
 const database=await import('../../../server/db.ts');pool=database.pool;authPool=database.authPool;
 const {generateShortAccessToken}=await import('../../../server/middleware/auth.ts');
 const {registerBusinessWorkflowRoutes}=await import('../../../server/routes/core/business-workflow-routes.ts');
 const app=express();app.use(express.json());registerBusinessWorkflowRoutes(app);
 server=await new Promise((resolve,reject)=>{const value=app.listen(0,'127.0.0.1',()=>resolve(value));value.once('error',reject);});
 const prefix='http://127.0.0.1:'+server.address().port+'/api/desk/business';
 const token=(user,company)=>generateShortAccessToken(user,'admin',company);
 const owner=token('a-owner',A),admin=token('a-admin',A),member=token('a-member',A),other=token('b-owner',B);
 async function call(method,path,auth,body,expected=200){
  const response=await fetch(prefix+path,{method,headers:{...(auth?{authorization:'Bearer '+auth}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const result=await response.json();assert.equal(response.status,expected,method+' '+path+' '+JSON.stringify(result));return result.data;
 }
 const settings=method=>`/payment-methods/${method}`;
 const base={enabled:true,currency:'AUD',recipientName:'Example Cleaning Pty Ltd',paymentTerms:'Use the invoice reference.',confirmedRecipient:true};
 const initial=await call('GET','/payment-methods',owner);
 assert.deepEqual(initial.methods,[]);
 await call('GET','/payment-methods',admin,undefined,403);
 await call('PUT',settings('payid'),admin,{...base,payidValue:'accounts@example.test',bankBsb:'',bankAccountNumber:''},403);
 await call('GET','/payment-methods?companyId='+A,owner,undefined,400);
 await call('GET','/payment-methods',member,undefined,403);
 await call('GET','/payment-methods',null,undefined,401);

 const payid=await call('PUT',settings('payid'),owner,{...base,payidValue:'accounts@example.test',bankBsb:'',bankAccountNumber:''});
 assert.equal(payid.version,1);assert.equal(payid.verifiedBy,'a-owner');assert.equal(typeof payid.verifiedAt,'string');
 await call('PUT',settings('bank_transfer'),owner,{...base,payidValue:'',bankBsb:'123-456',bankAccountNumber:'12345678'});
 await call('PUT',settings('cash'),owner,{...base,payidValue:'',bankBsb:'',bankAccountNumber:''});
 await call('PUT',settings('payid'),owner,{...base,confirmedRecipient:false,payidValue:'unverified@example.test',bankBsb:'',bankAccountNumber:''},400);
 await call('PUT',settings('bank_transfer'),owner,{...base,payidValue:'',bankBsb:'abcdef',bankAccountNumber:'12345678'},400);
 const settingsA=await call('GET','/payment-methods',owner);
 assert.deepEqual(settingsA.methods.map(m=>m.method),['bank_transfer','cash','payid']);
 assert.equal(settingsA.methods.find(m=>m.method==='bank_transfer').bankBsb,'123456');
 assert.deepEqual((await call('GET','/payment-methods',other)).methods,[],'another tenant sees only its own settings');

 const created=await call('POST','/quotes/'+quote+'/invoice',owner,{}),invoice=created.invoice,path='/invoices/'+invoice.id;
 assert.equal((await call('PATCH',path+'/status',owner,{action:'issue'})).status,'sent');
 const original=await call('GET',path+'/payment-instructions',owner);
 assert.equal(original.evidence,'configured');assert.equal(original.methods.length,3);
 assert.equal(original.methods.find(m=>m.method==='payid').payidValue,'accounts@example.test');
 assert.equal(original.methods.find(m=>m.method==='bank_transfer').bankBsb,'123456');
 assert.equal(JSON.stringify(original).includes('verifiedBy'),false);
 const changed=await call('PUT',settings('payid'),owner,{...base,payidValue:'new@example.test',bankBsb:'',bankAccountNumber:''});
 assert.equal(changed.version,2);
 const replay=await call('PUT',settings('payid'),owner,{...base,payidValue:'new@example.test',bankBsb:'',bankAccountNumber:''});
 assert.equal(replay.version,2);assert.equal(replay.created,false);
 const pinned=await call('GET',path+'/payment-instructions',owner);
 assert.equal(pinned.methods.find(m=>m.method==='payid').version,1);
 assert.equal(pinned.methods.find(m=>m.method==='payid').payidValue,'accounts@example.test','settings edits cannot redirect an issued invoice');
 await call('GET',path+'/payment-instructions',other,undefined,404);
 await call('GET',path+'/payment-instructions',member,undefined,403);
 const audit=await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE company_id=$1 AND action='business.payment_method.replace'",[A]);
 assert.equal(audit.rows[0].n,4,'three first versions and one changed PayID version have audit receipts; an exact replay adds none');
 assert.equal((await db.query("SELECT count(*)::int AS n FROM service_payment_method_versions WHERE company_id=$1 AND method='payid'",[A])).rows[0].n,2);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM service_invoice_payment_instructions WHERE company_id=$1 AND invoice_id=$2",[A,invoice.id])).rows[0].n,3);
 assert.equal((await db.query("SELECT has_table_privilege('desk_app','service_payment_method_current','UPDATE') AS can_update,has_table_privilege('desk_app','service_invoice_payment_instructions','INSERT') AS can_insert")).rows[0].can_update,false);
 assert.equal((await db.query("SELECT has_table_privilege('desk_app','service_invoice_payment_instructions','INSERT') AS can_insert")).rows[0].can_insert,false);
 assert.equal((await db.query("SELECT has_table_privilege('desk_app','service_payment_method_versions','INSERT') AS can_insert")).rows[0].can_insert,false);
 console.log('SERVICE_PAYMENT_METHODS_ACCEPTANCE_OK');
}finally{
 if(server)await new Promise(resolve=>server.close(resolve));
 if(pool)await pool.end();if(authPool&&authPool!==pool)await authPool.end();
 await db.end();await scratch.drop();
}
