// Actual mounted invoice read acceptance; runs only against disposable PostgreSQL.
// Customers are seeded here; #652 independently exercises the mounted customer API.
import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './tenancy-migration-chain.mjs';

assert.ok(enabled,'Disposable PostgreSQL opt-in required');
const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';
const U='33333333-3333-4333-8333-333333333333', X='44444444-4444-4444-8444-444444444444';
const scratch=await createScratchDatabase(), db=new pg.Client({connectionString:scratch.url});
let server,pool,authPool;
try{
 await db.connect();
 await ensureRestrictedRole(db);
 await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
 CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,
 action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
 for(const m of ['0010c_chatbot','0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0046_business_services','0047_quote_job_foundation','0048_service_invoices','0079_service_invoice_payment_evidence','0097_service_invoice_payment_reversals'])await db.query(readMigration(m));
 await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
 await db.query("INSERT INTO users(id) VALUES('a-owner'),('b-owner'),('a-member'),('suspended'),('revoked'),($1),($2)",[U,X]);
 await db.query("UPDATE users SET is_active=false WHERE id='suspended'");
 await db.query("UPDATE users SET name='Alpha Cleaner' WHERE id=$1",[U]);
 await db.query("UPDATE users SET name='Beta Cleaner' WHERE id=$1",[X]);
 await db.query(`INSERT INTO user_company_memberships(user_id,company_id,role) VALUES
 ('a-owner',$1,'owner'),('b-owner',$2,'owner'),('a-member',$1,'member'),('suspended',$1,'owner'),('revoked',$1,'admin'),($3,$1,'member'),($4,$2,'member')`,[A,B,U,X]);
 const customer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer A') RETURNING id",[A])).rows[0].id;
 const foreignCustomer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer B') RETURNING id",[B])).rows[0].id;
 const property=(await db.query("INSERT INTO properties(company_id,client_id,address) VALUES($1,$2,'1 Test Street') RETURNING id",[A,customer])).rows[0].id;


 // Populate historical invoices before the later visit completion guard is installed.
 // All quote and invoice constraints remain enabled; this is a disposable DB only.
 const ids=[];
 const exactInvoiceId='abcdefab-cdef-4abc-8def-abcdefabcdef';
 for(let n=0;n<101;n++){
  const j=(await db.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,'Historical job','draft',11000,'AUD') RETURNING id",[A,customer])).rows[0].id;
  const q=(await db.query("INSERT INTO estimates(company_id,client_id,currency,subtotal_cents,tax_cents,total_cents) VALUES($1,$2,'AUD',10000,1000,11000) RETURNING id",[A,customer])).rows[0].id;
  await db.query("UPDATE estimates SET status='sent' WHERE id=$1",[q]);
  await db.query("UPDATE estimates SET status='approved' WHERE id=$1",[q]);
  await db.query("UPDATE estimates SET work_order_id=$2 WHERE id=$1",[q,j]);
  await db.query("UPDATE work_orders SET status='completed',completed_at=now() WHERE id=$1",[j]);
  const row=(await db.query("INSERT INTO service_invoices(company_id,quote_id,work_order_id,client_id,currency,subtotal_cents,tax_cents,total_cents,updated_at,id) VALUES($1,$2,$3,$4,'AUD',10000,1000,11000,$5,COALESCE($6::uuid,gen_random_uuid())) RETURNING id",[A,q,j,customer,new Date(Date.UTC(2026,0,1,0,n)),n===0?exactInvoiceId:null])).rows[0];
  ids.push(row.id);
 }
 for(const m of ['0049_job_visits','0050_business_api_authority','0051_quote_price_snapshots','0078_service_payment_methods','0052_chatbot_booking_tables','0053_chatbot_booking_service_link','0054_booking_quote_link','0086_booking_calendar_settings','0088_booking_series','0092_service_invoice_share_links'])await db.query(readMigration(m));
 process.env.DATABASE_URL=scratch.url;
 delete process.env.AUTH_DATABASE_URL;
 delete process.env.AUTH_SECRETS_ISOLATED;
 process.env.NODE_ENV='test';
 process.env.JWT_SECRET='disposable-business-http-test-secret';
 process.env.DESK_APP_DB_ROLE='desk_app';
 const database=await import('../../../server/db.ts');
 pool=database.pool;authPool=database.authPool;
 const {generateShortAccessToken,authenticateToken,requireRole}=await import('../../../server/middleware/auth.ts');
 const {registerBusinessWorkflowRoutes}=await import('../../../server/routes/core/business-workflow-routes.ts');
 const {requireCompanyScope}=await import('../../../server/middleware/company-scope.ts');
 const {createDrizzleBookingStorage}=await import('../../../server/modules/chatbot/bookings/drizzle-booking-storage.ts');
 const {createBookingService}=await import('../../../server/modules/chatbot/bookings/booking-service.ts');
 const {createBookingRoutesService}=await import('../../../server/modules/chatbot/booking-routes/bookings-adapter.ts');
 const {createBookingRouter}=await import('../../../server/modules/chatbot/booking-routes/router.ts');
 const clock=()=>new Date('2027-01-01T00:00:00Z');
 const storage=createDrizzleBookingStorage({db:database.db,now:clock});
 const bookingService=createBookingService({storage,now:clock,enabled:true});
 const app=express();app.use(express.json());registerBusinessWorkflowRoutes(app);
 app.use('/booking-test',authenticateToken,requireCompanyScope(),createBookingRouter({
  service:createBookingRoutesService({service:bookingService,storage}),
  authenticate:authenticateToken,requireRole,env:{ENABLE_CHATBOT_BOOKING_ROUTES:'true'},
 }));
 server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
 const prefix='http://127.0.0.1:'+server.address().port+'/api/desk/business';
 const token=(user,company)=>generateShortAccessToken(user,'admin',company);
 const owner=token('a-owner',A),other=token('b-owner',B),member=token('a-member',A),revoked=token('revoked',A);
 async function call(method,path,auth,body,expected=200){
  const response=await fetch(prefix+path,{method,headers:{...(auth?{authorization:'Bearer '+auth}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const result=await response.json();
  assert.equal(response.status,expected,method+' '+path+' '+JSON.stringify(result));
  return result.data;
 }

 const latest=await call('GET','/invoices',owner);
 assert.equal(latest.length,100);
 assert.equal(latest.some(i=>i.id===ids[0]),false);
 const first=await call('GET','/invoices?limit=50&offset=0',owner);
 const second=await call('GET','/invoices?limit=50&offset=50',owner);
 const last=await call('GET','/invoices?limit=50&offset=100',owner);
 assert.equal(first.length,50);assert.equal(second.length,50);
 assert.equal(last.length,1);assert.equal(last[0].id,ids[0]);
 assert.equal(new Set([...first,...second,...last].map(i=>i.id)).size,101);
 const found=await call('GET','/invoices/'+ids[0],owner);
 assert.equal(found.id,ids[0]);assert.equal(found.companyId,A);assert.equal(found.clientId,customer);
 assert.equal(found.totalCents,11000);
 assert.equal(ids[0],exactInvoiceId);
 const upper='/invoices/'+exactInvoiceId.toUpperCase();
 const lower='/invoices/'+exactInvoiceId;
 const before=(await db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n;
 for(const action of ['', '/payments', '/payment-instructions', '/share-link']){
  const expected=await call('GET',lower+action,owner);
  assert.deepEqual(await call('GET',upper+action,owner),expected);
  await call('GET',upper+action,other,undefined,404);
  await call('GET',upper+action,member,undefined,403);
 }
 assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n,before);
 assert.deepEqual(await call('GET','/invoices?limit=50&offset=100',other),[]);
 await call('GET','/invoices/'+ids[0],other,undefined,404);
 await call('GET','/invoices/'+ids[0],member,undefined,403);
 await call('GET','/invoices/'+ids[0],null,undefined,401);
 for(const path of ['/invoices?limit=101','/invoices?offset=-1','/invoices?offset=100001','/invoices?limit=1&limit=2','/invoices?companyId='+B,'/invoices/'+ids[0]+'?companyId='+B,'/invoices/not-a-uuid'])
  await call('GET',path,owner,undefined,400);
 console.log('INVOICE_READ_ACCEPTANCE_OK');
}finally{
 if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
 if(authPool&&authPool!==pool)await authPool.end();
 if(pool)await pool.end();
 await db.end();await scratch.drop();
}
