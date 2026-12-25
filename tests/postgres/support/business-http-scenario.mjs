// Actual mounted business route acceptance; runs only against disposable PostgreSQL.
// Customers are seeded here; #652 independently exercises the mounted customer API.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import express from 'express';
import pg from 'pg';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './tenancy-migration-chain.mjs';
import {seedPaidPlan} from './paid-plan-fixture.mjs';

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
 for(const m of ['0010c_chatbot','0014_workforce_tool_tables','0017_user_company_memberships','0030_tzfd_site_connections','0041_company_invitations','0044_clients_properties','0046_business_services','0047_quote_job_foundation','0048_service_invoices','0079_service_invoice_payment_evidence','0097_service_invoice_payment_reversals','0049_job_visits','0050_business_api_authority','0077_company_ai_monthly_budget','0051_quote_price_snapshots','0052_chatbot_booking_tables','0053_chatbot_booking_service_link','0054_booking_quote_link','0056_chatbot_booking_staff_hours','0063_staff_hours_generation','0073_tzfd_paid_site_grants','0086_booking_calendar_settings','0088_booking_series','0089_tzfd_booking_site_grants','0100_api_v1_visit_creation_receipts'])await db.query(readMigration(m));
 await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[A,B]);
 await db.query("INSERT INTO users(id) VALUES('a-owner'),('b-owner'),('a-member'),('suspended'),('revoked'),($1),($2)",[U,X]);
 await db.query("UPDATE users SET is_active=false WHERE id='suspended'");
 await db.query("UPDATE users SET name='Alpha Cleaner' WHERE id=$1",[U]);
 await db.query("UPDATE users SET name='Beta Cleaner' WHERE id=$1",[X]);
 await db.query(`INSERT INTO user_company_memberships(user_id,company_id,role) VALUES
 ('a-owner',$1,'owner'),('b-owner',$2,'owner'),('a-member',$1,'member'),('suspended',$1,'owner'),('revoked',$1,'admin'),($3,$1,'member'),($4,$2,'member')`,[A,B,U,X]);
 // Quotes and invoices are paid features; both test companies hold a current paid plan.
 const quoteSubscription=await seedPaidPlan(db,A,'a-owner');await seedPaidPlan(db,B,'b-owner',{tier:'agent_team',origin:'plugin'});
 const quotePlan=(await db.query('SELECT plan_id FROM user_subscriptions WHERE id=$1',[quoteSubscription])).rows[0].plan_id;
 const setQuoteFunding=(origin,funding)=>db.query("UPDATE plans SET monthly_price=$2,features=jsonb_set(jsonb_set(features,'{titan_zero_commercial,origin}',to_jsonb($3::text)),'{titan_zero_commercial,funding}',to_jsonb($4::text)) WHERE id=$1",[quotePlan,funding==='managed'?99:79,origin,funding]);
 const customer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer A') RETURNING id",[A])).rows[0].id;
 const foreignCustomer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer B') RETURNING id",[B])).rows[0].id;
 const property=(await db.query("INSERT INTO properties(company_id,client_id,address) VALUES($1,$2,'1 Test Street') RETURNING id",[A,customer])).rows[0].id;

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
 const app=express();app.use(express.json({verify:(req,res,buf)=>{req.rawBody=buf;}}));registerBusinessWorkflowRoutes(app);
 // Real signed plugin booking transport and native owner APIs share the same
 // canonical disposable tenant database; no remote service or bridge effect.
 const {registerSignedFrontDeskBookingRoute,TZFD_BOOKING_PATH}=await import('../../../server/infrastructure/front-desk/booking-transaction.ts');
 const {BOOKING_CONTRACT,BOOKING_AUDIENCE}=await import('../../../server/infrastructure/front-desk/booking-contract.ts');
 const {sign}=await import('../../../server/infrastructure/front-desk/contract.ts');
 const signedSite='native-handoff-synthetic',signedConnection=randomUUID(),signedSecret=randomBytes(32).toString('hex');
 await db.query("INSERT INTO tzfd_site_connections(id,company_id,site_id,secret_ciphertext,status,paired_at) VALUES($1,$2,$3,$4,'active',clock_timestamp())",[signedConnection,A,signedSite,signedSecret]);
 const {withTenant}=await import('../../../server/infrastructure/database/tenant-context.ts');
 const {createBookingSiteGrantStore}=await import('../../../server/infrastructure/front-desk/booking-grant-store.ts');
 const grants=createBookingSiteGrantStore((co,work)=>withTenant(pool,co,work));
 registerSignedFrontDeskBookingRoute(app,{db:database.db,decrypt:v=>v,env:{CHATBOT_BOOKINGS_ENABLED:'true',TZFD_BOOKING_ENABLED:'true',TZFD_BOOKING_CONNECTION_IDS:signedConnection},clock:()=>clock().getTime(),bridgeEvent:()=>{},rateLimiter:(req,res,next)=>next()});
 // Reuse the actual Assistant HTTP route and native membership guard. The
 // registry uses a test audit sink, not production audit persistence.
 const {registerAssistantReadRoutes}=await import('../../../server/routes/core/assistant-read-routes.ts');
 const {customerAccess}=await import('../../../server/routes/core/customer-access.ts');
 const {createToolRegistry}=await import('../../../server/workforce/runtime/tool-registry.ts');
 const {customerCountDefinition,readCustomerCount}=await import('../../../server/intelligence/assistant-customer-read.ts');
 const {businessCountDefinition,readBusinessCount,JOB_COUNT_TOOL,OVERDUE_COUNT_TOOL}=await import('../../../server/intelligence/assistant-business-read.ts');
 const assistantAudit=[],assistantReads=[];
 let approvalAttempts=0;
 const unexpectedApproval=async()=>{approvalAttempts++;throw Error('Assistant read must not request approval');};
 const registry=createToolRegistry({gate:{gateAction:unexpectedApproval,readApproval:unexpectedApproval,claimApproval:unexpectedApproval},audit:{record:event=>{assistantAudit.push(event);}},redact:value=>value});
 registry.register(customerCountDefinition((co,actor,signal)=>withTenant(pool,co,async client=>{
  assert.equal(signal.aborted,false);assistantReads.push([co,'customers']);return readCustomerCount(client,co,actor);
 })));
 for(const tool of [JOB_COUNT_TOOL,OVERDUE_COUNT_TOOL])registry.register(businessCountDefinition(tool,(co,actor,capability,signal)=>withTenant(pool,co,async client=>{
  assert.equal(signal.aborted,false);assistantReads.push([co,actor,capability]);return readBusinessCount(client,co,actor,capability);
 })));
 registerAssistantReadRoutes(app,{authenticate:authenticateToken,requireMember:customerAccess(pool),registry});
 const {registerStaffSettingsRoutes}=await import('../../../server/routes/core/staff-settings-routes.ts');
 registerStaffSettingsRoutes(app,{pool,authenticate:authenticateToken});
 app.use('/booking-test',authenticateToken,requireCompanyScope(),createBookingRouter({
  service:createBookingRoutesService({service:bookingService,storage}),
  authenticate:authenticateToken,requireRole,env:{ENABLE_CHATBOT_BOOKING_ROUTES:'true'},
 }));
 server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
 const prefix='http://127.0.0.1:'+server.address().port+'/api/desk/business';
 const token=(user,company)=>generateShortAccessToken(user,'admin',company);
 const owner=token('a-owner',A),other=token('b-owner',B),member=token('a-member',A),revoked=token('revoked',A);
 async function call(method,path,auth,body,expected=200,extraHeaders={}){
  const response=await fetch(prefix+path,{method,headers:{...(auth?{authorization:'Bearer '+auth}:{}),...(body===undefined?{}:{'content-type':'application/json'}),...extraHeaders},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const result=await response.json();
  assert.equal(response.status,expected,method+' '+path+' '+JSON.stringify(result));
  return expected===200?result.data:result;
 }
 await call('GET','/services',null,undefined,401);
 await call('GET','/services','bad',undefined,403);
 await call('GET','/services',member,undefined,403);
 await call('GET','/services',token('a-owner',B),undefined,403);
 await call('GET','/services',token('suspended',A),undefined,403);
 await call('GET','/services',revoked);
 await db.query("DELETE FROM user_company_memberships WHERE user_id='revoked' AND company_id=$1",[A]);
 await call('GET','/services',revoked,undefined,403);
 assert.deepEqual(await call('GET','/staff',owner),[{id:U,name:'Alpha Cleaner',companyId:A,role:'member'}]);
 assert.deepEqual(await call('GET','/staff?search=cleaner&limit=1',other),[{id:X,name:'Beta Cleaner',companyId:B,role:'member'}]);
 assert.deepEqual(await call('GET','/staff?search=missing',owner),[]);
 await call('GET','/staff?limit=101',owner,undefined,400);
 await call('GET','/staff?companyId='+B,owner,undefined,400);
 await call('GET','/staff',member,undefined,403);
 await call('GET','/staff',revoked,undefined,403);
 // Starter proposals use the same authenticated live membership boundary; no writes.
 const starterPath='/onboarding/starter?industry=cleaning&currency=AUD&timezone=Australia%2FMelbourne';
 const starter=await call('GET',starterPath,owner);
 assert.equal(starter.version,1);
 assert.equal(starter.timezone,'Australia/Melbourne');
 assert.equal(starter.currency,'AUD');
 assert.equal(starter.requiresConfirmation,true);
 assert.equal(starter.taxRegistration,null);
 assert.equal(starter.externalConsent,null);
 assert.deepEqual(starter.services.map(service=>service.name),['Regular clean','Deep clean','End-of-lease / bond clean','Commercial clean']);
 assert.deepEqual(starter.services.map(service=>service.durationMinutes),[120,180,480,240]);
 assert.ok(starter.services.every(service=>service.rateCents===null&&service.pricingMode===null));
 assert.deepEqual(await call('GET',starterPath,owner),starter);
 assert.deepEqual(await call('GET',starterPath,other),starter);
 await call('GET',starterPath,null,undefined,401);
 await call('GET',starterPath,member,undefined,403);
 await call('GET',starterPath,revoked,undefined,403);
 await call('GET',starterPath,token('a-owner',B),undefined,403);
 await call('GET',starterPath+'&companyId='+B,owner,undefined,400);
 await call('GET',starterPath+'&industry=trades',owner,undefined,400);
 await call('GET','/onboarding/starter?industry=unknown&currency=AUD&timezone=UTC',owner,undefined,400);
 await call('GET','/onboarding/starter?industry=cleaning&currency=AUD&timezone=Invalid%2FZone',owner,undefined,400);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM business_services')).rows[0].n,0);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n,0);
 const serviceInput={name:'Cleaning',pricingMode:'hourly',rateCents:10000,currency:'AUD',durationMinutes:90};
 const creationId='44444444-4444-4444-8444-444444444444';
 const s=await call('POST','/services',owner,{...serviceInput,creationId});
 assert.equal(s.id,creationId);
 assert.deepEqual(await call('POST','/services',owner,{...serviceInput,creationId}),s);
 assert.deepEqual(await call('GET','/services/'+creationId,owner),s);
 await call('POST','/services',owner,{...serviceInput,creationId,rateCents:1},409);
 await call('GET','/services/'+creationId,other,undefined,404);
 assert.equal(s.companyId,A);
 assert.deepEqual(await call('GET','/services',other),[]);
 const quoteInput={clientId:customer,propertyId:property,serviceId:s.id,durationMinutes:90,taxRateBps:1000,creationKey:'full-journey'};
 const priorAudit=(await db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n;
 await db.query("UPDATE user_subscriptions SET current_period_end=now()-interval '1 minute' WHERE id=$1",[quoteSubscription]);
 await call('POST','/quotes',owner,quoteInput,402);
 await call('POST','/quotes',member,quoteInput,403);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM estimates')).rows[0].n,0);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n,priorAudit);
 await db.query("UPDATE user_subscriptions SET current_period_end=now()+interval '30 days' WHERE id=$1",[quoteSubscription]);
 // A syntactically valid but unsellable plugin-origin managed SKU is not a
 // usable commercial grant. It must not create native paid business records.
 await setQuoteFunding('plugin','managed');
 await call('POST','/quotes',owner,quoteInput,402);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM estimates')).rows[0].n,0);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n,priorAudit);
 await setQuoteFunding('native','managed');

 await call('POST','/quotes',owner,{...quoteInput,companyId:B},400);
 await call('POST','/quotes',owner,{...quoteInput,clientId:foreignCustomer},404);
 await call('POST','/quotes',other,quoteInput,404);
 // A failed durable receipt must roll back the actual quote write.
 await db.query(`CREATE FUNCTION reject_test_quote_audit() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN IF NEW.action='business.quote.create' THEN RAISE EXCEPTION 'test audit failure'; END IF; RETURN NEW; END $$;
 CREATE TRIGGER reject_test_quote_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION reject_test_quote_audit();`);
 await call('POST','/quotes',owner,{...quoteInput,creationKey:'audit-rollback'},500);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM estimates WHERE creation_key='audit-rollback'")).rows[0].n,0);
 await db.query('DROP TRIGGER reject_test_quote_audit ON audit_logs; DROP FUNCTION reject_test_quote_audit();');
 const [q1,q2]=await Promise.all([call('POST','/quotes',owner,quoteInput),call('POST','/quotes',owner,quoteInput)]);
 const q=q1.quote;
 assert.equal(q.id,q2.quote.id);assert.equal(Number(q1.created)+Number(q2.created),1);
 assert.deepEqual([q.subtotalCents,q.taxCents,q.totalCents],[15000,1500,16500]);
 await call('PUT','/services/'+s.id,owner,{...serviceInput,rateCents:20000,expectedVersion:s.version});
 const qReplay=await call('POST','/quotes',owner,quoteInput);
 assert.equal(qReplay.quote.totalCents,16500);assert.equal(qReplay.created,false);
 await call('POST','/quotes',owner,{...quoteInput,durationMinutes:60},409);
 assert.deepEqual(await call('GET','/quotes',other),[]);
 const qp='/quotes/'+q.id;
 // Read the exact historical record and page through canonical quote rows.
 const beforeQuoteReads=(await db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n;
 const exactQuote=await call('GET',qp,owner);
 assert.equal(exactQuote.id,q.id);assert.equal(exactQuote.totalCents,16500);assert.equal(exactQuote.companyId,A);
 assert.deepEqual(await call('GET','/quotes?limit=1&offset=0',owner),[exactQuote]);
 assert.deepEqual(await call('GET','/quotes?limit=1&offset=1',owner),[]);
 await call('GET',qp,other,undefined,404);
 await call('GET',qp,member,undefined,403);
 await call('GET',qp,revoked,undefined,403);
 await call('GET',qp,null,undefined,401);
 await call('GET',qp+'?companyId='+B,owner,undefined,400);
 await call('GET','/quotes?limit=101',owner,undefined,400);
 await call('GET','/quotes?offset=-1',owner,undefined,400);
 await call('GET','/quotes?limit=1&limit=2',owner,undefined,400);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n,beforeQuoteReads);
 await call('POST',qp+'/job',owner,{title:'Clean'},409);
 await call('PATCH',qp+'/status',other,{status:'sent'},404);
 await call('PATCH',qp+'/status',owner,{status:'sent'});
 await call('PATCH',qp+'/status',owner,{status:'sent'}); // exact replay must not append a receipt
 await call('PATCH',qp+'/status',owner,{status:'approved'});
 const [j1,j2]=await Promise.all([call('POST',qp+'/job',owner,{title:'Clean'}),call('POST',qp+'/job',owner,{title:'Clean'})]);
 assert.equal(j1.id,j2.id);assert.equal(Number(j1.created)+Number(j2.created),1);
 const j='/jobs/'+j1.id;
 await call('POST',qp+'/invoice',owner,{},409);
 await call('PATCH',j+'/status',owner,{status:'scheduled'},409);
 const start='2027-01-05T00:00:00Z',end='2027-01-05T01:30:00Z';
 // Exercise the current keyed native route through the real tenant transaction.
 const visitKey=randomUUID(),headers={'Idempotency-Key':visitKey};
 const beforeVisitAudit=(await db.query("SELECT count(*)::int n FROM audit_logs WHERE company_id=$1 AND action='business.visit.create'",[A])).rows[0].n;
 const [v,replayedVisit]=await Promise.all([call('POST',j+'/visits',owner,{start,end},200,headers),call('POST',j+'/visits',owner,{start,end},200,headers)]);
 const vp=j+'/visits/'+v.id;
 assert.equal(v.id,replayedVisit.id);
 assert.equal((await db.query('SELECT count(*)::int n FROM visits WHERE company_id=$1 AND work_order_id=$2',[A,j1.id])).rows[0].n,1);
 assert.equal((await db.query("SELECT count(*)::int n FROM audit_logs WHERE company_id=$1 AND action='business.visit.create'",[A])).rows[0].n,beforeVisitAudit+1);
 await call('POST',j+'/visits',owner,{start,end},400,{'Idempotency-Key':'malformed'});
 await call('POST',j+'/visits',member,{start,end},403,headers);
 await call('POST',j+'/visits',revoked,{start,end},403,headers);
 await call('POST',j+'/visits',other,{start,end},404,headers);
 assert.equal((await call('POST',j+'/visits',owner,{start,end:'2027-01-05T02:00:00Z'},409,headers)).code,'IDEMPOTENCY_KEY_REUSED');
 await call('PATCH',vp+'/assignment',owner,{userId:X},409);
 await call('PATCH',vp+'/assignment',other,{userId:X},404);
 await call('PATCH',vp+'/assignment',owner,{userId:U});
 assert.equal((await call('POST',j+'/visits',owner,{start,end},409,headers)).code,'IDEMPOTENCY_KEY_REUSED');
 assert.equal((await db.query('SELECT count(*)::int n FROM visits WHERE company_id=$1 AND work_order_id=$2',[A,j1.id])).rows[0].n,1);
 await call('PATCH',vp+'/assignment',owner,{userId:U}); // exact replay must not append a receipt
 assert.equal((await call('PATCH',vp+'/status',owner,{status:'arrived'},409)).code,'JOB_NOT_SCHEDULED');
 assert.equal((await call('GET',j+'/visits',owner))[0].status,'scheduled');
 await call('PATCH',j+'/status',owner,{status:'scheduled'});
 await call('PATCH',j+'/status',owner,{status:'scheduled'}); // exact replay must not append a receipt
 await call('PATCH',vp+'/status',owner,{status:'arrived'});
 await call('PATCH',vp+'/status',owner,{status:'arrived'}); // exact replay must not append a receipt
 await call('PATCH',vp+'/status',owner,{status:'in_progress'});
 assert.equal((await call('PATCH',vp+'/status',owner,{status:'completed',completionNote:'Premature'},409)).code,'JOB_NOT_STARTED');
 await call('PATCH',j+'/status',owner,{status:'in_progress'});
 await call('PATCH',vp+'/status',owner,{status:'completed'},409);
 await call('PATCH',j+'/status',owner,{status:'completed'},409);
 await call('PATCH',vp+'/status',owner,{status:'completed',completionNote:'Service completed'});
 await call('PATCH',vp+'/status',owner,{status:'completed',completionNote:'Service completed'}); // exact replay must not append a receipt
 await call('PATCH',j+'/status',owner,{status:'completed'});
 await call('PATCH',j+'/status',owner,{status:'completed'}); // exact replay must not append a receipt
 await setQuoteFunding('plugin','managed');
 const beforeInvalidInvoice=(await db.query('SELECT count(*)::int n FROM audit_logs')).rows[0].n;
 await call('POST',qp+'/invoice',owner,{},402);
 assert.equal((await db.query('SELECT count(*)::int n FROM service_invoices')).rows[0].n,0);
 assert.equal((await db.query('SELECT count(*)::int n FROM audit_logs')).rows[0].n,beforeInvalidInvoice);
 assert.equal((await call('GET',qp,owner)).id,q.id);
 // A verified plugin BYOK subscription still unlocks native paid business features.
 await setQuoteFunding('plugin','byok');
 const [i1,i2]=await Promise.all([call('POST',qp+'/invoice',owner,{}),call('POST',qp+'/invoice',owner,{})]);
 const invoice=i1.invoice;
 assert.equal(invoice.id,i2.invoice.id);assert.equal(Number(i1.created)+Number(i2.created),1);assert.equal(invoice.totalCents,16500);
 const ip='/invoices/'+invoice.id;
 await setQuoteFunding('plugin','managed');
 assert.equal((await call('GET',ip,owner)).id,invoice.id,'historical invoice remains readable');
 await setQuoteFunding('native','byok');
 await call('PATCH',ip+'/status',owner,{action:'issue'});
 const payment={amountCents:6000,currency:'AUD',method:'payid',idempotencyKey:'receipt-1',receivedOn:'2026-12-18',reference:'bank-entry-1',evidenceNote:'Matched cleared funds',confirmedReceived:true};
 await call('POST',ip+'/payments',other,payment,404);
 const [p1,p2]=await Promise.all([call('POST',ip+'/payments',owner,payment),call('POST',ip+'/payments',owner,payment)]);
 assert.equal(p1.paymentId,p2.paymentId);assert.equal(Number(p1.created)+Number(p2.created),1);
 await call('POST',ip+'/payments',owner,{...payment,amountCents:1},409);
 await call('POST',ip+'/payments',owner,{...payment,amountCents:10501,idempotencyKey:'overpay'},409);
 const paid=await call('POST',ip+'/payments',owner,{...payment,amountCents:10500,idempotencyKey:'receipt-2'});
 assert.equal(paid.invoice.status,'paid');assert.equal(paid.invoice.paidCents,16500);
 assert.equal((await call('POST',ip+'/payments',owner,payment)).created,false);
 assert.deepEqual(await call('GET','/invoices',other),[]);
 assert.equal((await call('GET','/invoices',owner))[0].paidCents,16500);
 const receiptCounts=(await db.query('SELECT action,count(*)::int AS n FROM audit_logs WHERE company_id=$1 GROUP BY action',[A])).rows;
 assert.deepEqual(Object.fromEntries(receiptCounts.map(r=>[r.action,r.n])),{
  'business.service.create':1,'business.service.replace':1,'business.quote.create':1,'business.quote.transition':2,
  'business.job.create':1,'business.job.transition':3,'business.visit.create':1,'business.visit.assign':1,'business.visit.transition':3,
  'business.invoice.create':1,'business.invoice.transition':1,'business.payment.record':2
 });
 assert.equal((await db.query('SELECT count(*)::int AS n FROM service_invoice_payments')).rows[0].n,2);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_logs WHERE company_id=$1',[B])).rows[0].n,0);
 // Legacy stranded job: preserve the original visit and use only explicit audited parent transitions.
 const legacyQuote=(await call('POST','/quotes',owner,{...quoteInput,creationKey:'legacy-recovery'})).quote;
 const lqp='/quotes/'+legacyQuote.id;
 await call('PATCH',lqp+'/status',owner,{status:'sent'});
 await call('PATCH',lqp+'/status',owner,{status:'approved'});
 const legacyJob=await call('POST',lqp+'/job',owner,{title:'Legacy stranded job'});
 const lj='/jobs/'+legacyJob.id;
 const lv=await call('POST',lj+'/visits',owner,{start,end});
 const lvp=lj+'/visits/'+lv.id;
 await call('PATCH',lvp+'/assignment',owner,{userId:U});
 // Seed an old persisted state using only this disposable fixture database.
 await db.query("UPDATE visits SET status='arrived',arrived_at=now() WHERE id=$1",[lv.id]);
 await db.query("UPDATE visits SET status='in_progress' WHERE id=$1",[lv.id]);
 await db.query("UPDATE visits SET status='completed',completed_at=now(),tech_notes='Historical work' WHERE id=$1",[lv.id]);
 const before=(await db.query('SELECT * FROM visits WHERE id=$1',[lv.id])).rows[0];
 await call('POST',lqp+'/invoice',owner,{},409);
 await call('PATCH',lj+'/status',other,{status:'scheduled'},404);
 await call('PATCH',lj+'/status',member,{status:'scheduled'},403);
 await call('PATCH',lj+'/status',owner,{status:'completed'},409);
 for(const status of ['scheduled','in_progress','completed']){
  assert.equal((await call('PATCH',lj+'/status',owner,{status})).status,status);
  assert.equal((await call('PATCH',lj+'/status',owner,{status})).status,status);
 }
 assert.deepEqual((await db.query('SELECT * FROM visits WHERE id=$1',[lv.id])).rows[0],before);
 const recovered=await call('POST',lqp+'/invoice',owner,{});
 assert.equal(recovered.invoice.totalCents,legacyQuote.totalCents);
 assert.equal((await call('POST',lqp+'/invoice',owner,{})).invoice.id,recovered.invoice.id);
 await call('POST',lqp+'/invoice',other,{},404);
 const recoveryReceipts=(await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE company_id=$1 AND action='business.job.transition' AND resource_id=$2",[A,legacyJob.id])).rows[0].n;
 assert.equal(recoveryReceipts,3);
 // Mounted booking binding: not a matching email, only a deliberate tenant operator action.
 const calendar=(await bookingService.createCalendar(A,{
  name:'Main',timezone:'Australia/Melbourne',
  availability:Object.fromEntries(['monday','tuesday','wednesday','thursday','friday','saturday','sunday']
    .map(day=>[day,{enabled:true,start:'00:00',end:'23:59'}])),
 })).id;
 const bookingStart='2027-01-08T00:00:00Z',bookingEnd='2027-01-08T01:30:00Z';
 const booking=(await db.query("INSERT INTO chatbot_appointments(company_id,calendar_id,customer_name,starts_at,ends_at,staff_user_id,price_cents,currency,service_id,service_version) VALUES($1,$2,'Booking contact',$3,$4,$5,30000,'AUD',$6,2) RETURNING id",[A,calendar,bookingStart,bookingEnd,U,s.id])).rows[0].id;
 const sw='/bookings/'+booking;
 const binding={clientId:customer,propertyId:property,verified:true,expectedVersion:1};
 const bookingQuote={clientId:customer,propertyId:property,serviceId:s.id,taxRateBps:1000,expectedVersion:1};
 const handoff=await call('GET',sw+'/handoff',owner);
 assert.equal(handoff.bookingId,booking);assert.deepEqual(handoff.contact,{name:'Booking contact',email:null,phone:null});assert.equal(handoff.binding,null);assert.equal(handoff.latestQuote,null);
 await call('GET',sw+'/handoff',member,undefined,403);await call('GET',sw+'/handoff',other,undefined,404);
 await call('POST',sw+'/quote',owner,bookingQuote,409);
 await call('POST',sw+'/customer-binding',null,binding,401);
 await call('POST',sw+'/customer-binding',member,binding,403);
 await call('POST',sw+'/customer-binding',other,binding,404);
 await call('POST',sw+'/customer-binding',owner,{...binding,verifiedBy:'someone-else'},400);
 await call('POST',sw+'/customer-binding',owner,{...binding,expectedVersion:2},409);
 const bound=await call('POST',sw+'/customer-binding',owner,binding);
 assert.equal(bound.verifiedBy,'a-owner');assert.equal(bound.companyId,A);assert.equal(bound.bookingId,booking);assert.equal(bound.bookingVersion,1);
 assert.equal((await call('GET',sw+'/handoff',owner)).binding.clientId,customer);
 assert.equal((await call('POST',sw+'/customer-binding',owner,binding)).created,false);
 const secondCustomer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Other same company contact') RETURNING id",[A])).rows[0].id;
 await call('POST',sw+'/quote',owner,{...bookingQuote,clientId:secondCustomer,propertyId:null},409);
 await call('POST',sw+'/quote',owner,{...bookingQuote,expectedVersion:2},409);
 const [bq,bqr]=await Promise.all([call('POST',sw+'/quote',owner,bookingQuote),call('POST',sw+'/quote',owner,bookingQuote)]);
 assert.equal(bq.quote.id,bqr.quote.id);assert.equal(Number(bq.created)+Number(bqr.created),1);
 assert.equal((await call('GET',sw+'/handoff',owner)).latestQuote.id,bq.quote.id);
 const bqp='/quotes/'+bq.quote.id;
 await call('PATCH',bqp+'/status',owner,{status:'sent'});
 await call('PATCH',bqp+'/status',owner,{status:'approved'});
 const [bj,bjr]=await Promise.all([call('POST',bqp+'/job',owner,{title:'Booked visit'}),call('POST',bqp+'/job',owner,{title:'Booked visit'})]);
 assert.equal(bj.id,bjr.id);assert.equal(bj.visitId,bjr.visitId);assert.equal(Number(bj.created)+Number(bjr.created),1);
 assert.equal((await call('GET',sw+'/handoff',owner)).latestQuote.workOrderId,bj.id);
 const receipts=(await db.query("SELECT action,count(*)::int AS n FROM audit_logs WHERE company_id=$1 AND ((action='business.quote.create' AND resource_id=$2) OR (action='business.job.create' AND resource_id=$3)) GROUP BY action",[A,bq.quote.id,bj.id])).rows;
 assert.deepEqual(Object.fromEntries(receipts.map(r=>[r.action,r.n])),{'business.quote.create':1,'business.job.create':1});
 const bookingUrl='http://127.0.0.1:'+server.address().port+'/booking-test/bookings/'+booking;
 async function changeBooking(method,path,key,body,expected,auth=owner,targetUrl=bookingUrl){
  const result=await fetch(targetUrl+path,{method,headers:{authorization:'Bearer '+auth,
    'content-type':'application/json','idempotency-key':key},body:JSON.stringify(body)});
  const type=result.headers.get('content-type')??'';
  assert.match(type,/application\/json/i,method+' '+path+' returned HTTP '+result.status+' (expected JSON)');
  const parsed=await result.json();
  assert.equal(result.status,expected,method+' '+path+' '+JSON.stringify(parsed));
  return parsed;
 }
 const movedStart='2027-01-08T02:00:00Z',movedEnd='2027-01-08T03:30:00Z';
 const move={startsAt:movedStart,endsAt:movedEnd,expectedVersion:1};
 await changeBooking('PATCH','','move-foreign-0001',move,404,other);
 const moved=await changeBooking('PATCH','','move-booking-0001',move,200);
 const retried=await changeBooking('PATCH','','move-booking-0001',move,200);
 assert.equal(moved.version,2);assert.equal(retried.version,2);
 const visitPath='/jobs/'+bj.id+'/visits/'+bj.visitId;
 // Booking conversion already schedules its parent atomically; arrival is valid.
 assert.equal((await db.query('SELECT status FROM work_orders WHERE company_id=$1 AND id=$2',[A,bj.id])).rows[0].status,'scheduled');
 await call('PATCH',visitPath+'/status',owner,{status:'arrived'});
 const blocked=await changeBooking('POST','/cancel','cancel-booking-0001',{expectedVersion:2},409);
 assert.match(blocked.error,/Staff must review.*No change was made/);
 const rows=(await db.query(`SELECT b.status,b.version,b.starts_at,v.status AS visit_status,v.scheduled_start
  FROM chatbot_appointments b JOIN estimates q ON q.company_id=b.company_id AND q.booking_id=b.id
  JOIN visits v ON v.company_id=q.company_id AND v.id=q.booking_visit_id WHERE b.id=$1`,[booking])).rows;
 assert.deepEqual(rows,[{status:'confirmed',version:2,starts_at:new Date(movedStart),
  visit_status:'arrived',scheduled_start:new Date(movedStart)}]);
 const mutations=(await db.query('SELECT operation,count(*)::int AS n FROM chatbot_booking_requests WHERE appointment_id=$1 GROUP BY operation',[booking])).rows;
 assert.deepEqual(mutations,[{operation:'reschedule',n:1}]);
 // Assistant queries must use live native membership, not the JWT's admin role.
 // Seed one historical unpaid invoice in the disposable DB, preserving the
 // immutable quote/job snapshot. The earlier paid invoice stays excluded.
 await db.query("UPDATE service_invoices SET status='sent',issued_at=now()-interval '3 days',due_at=now()-interval '2 days' WHERE id=$1 AND status='draft'",[recovered.invoice.id]);
 const assistantUrl='http://127.0.0.1:'+server.address().port+'/api/desk/assistant/read';
 async function ask(body,auth,expected=200){
  const response=await fetch(assistantUrl,{method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:'Bearer '+auth}:{})},body:JSON.stringify(body)});
  const result=await response.json();
  assert.equal(response.status,expected,JSON.stringify(result));
  if(expected===200){assert.equal(response.headers.get('cache-control'),'no-store');return result.data;}
  assert.equal(Object.hasOwn(result,'data'),false);
 }
 const snapshot=async()=>({
  jobs:(await db.query('SELECT id,status FROM work_orders ORDER BY id')).rows,
  invoices:(await db.query('SELECT id,status,paid_cents,due_at FROM service_invoices ORDER BY id')).rows,
  receipts:(await db.query('SELECT id FROM service_invoice_payments ORDER BY id')).rows,
  businessAudit:(await db.query('SELECT id FROM audit_logs ORDER BY id')).rows,
 });
 const prior=await snapshot();
 const question=text=>({text});
 const noReadCount=assistantReads.length;
 await ask(question('job count'),null,401);
 await ask(question('job count'),revoked,403);
 await ask(question('job count'),token('suspended',A),403);
 await ask(question('job count'),token('a-owner',B),403);
 await ask({text:'job count',companyId:B},owner,400);
 assert.equal(assistantReads.length,noReadCount);
 assert.deepEqual(await ask(question('customer count'),member),{kind:'answer',text:'Your company has 2 customers.',count:2,source:'clients'});
 assert.deepEqual(await ask(question('job count'),owner),{kind:'answer',text:'Your company has 3 jobs.',count:3,source:'work_orders'});
 assert.deepEqual(await ask(question('overdue invoice count'),owner),{kind:'answer',text:'Your company has 1 overdue invoice.',count:1,source:'service_invoices'});
 assert.equal((await ask(question('job count'),other)).count,0);
 assert.equal((await ask(question('overdue invoice count'),other)).count,0);
 assert.deepEqual(await ask(question('business overview'),owner),{kind:'overview',customers:2,jobs:3,overdueInvoices:1,recommendation:'review_overdue'});
 const otherOverview=await ask(question('business overview'),other);assert.equal(otherOverview.jobs,0);assert.equal(otherOverview.overdueInvoices,0);assert.equal(otherOverview.recommendation,'none');
 await ask(question('business overview'),member,503);
 await ask(question('ai business review'),member,503);
 await ask(question('business overview'),revoked,403);
 await ask(question('job count'),member,503);
 await ask(question('overdue invoice count'),member,503);
 // Promote/demote in the canonical membership table without changing the token.
 await db.query("UPDATE user_company_memberships SET role='admin' WHERE user_id='a-member' AND company_id=$1",[A]);
 assert.equal((await ask(question('job count'),member)).count,3);
 await db.query("UPDATE user_company_memberships SET role='member' WHERE user_id='a-member' AND company_id=$1",[A]);
 await ask(question('job count'),member,503);
 const readCount=assistantReads.length;
 assert.deepEqual(await ask(question('count jobs and delete them'),owner),{kind:'unsupported'});
 assert.equal(assistantReads.length,readCount);
 assert.ok(assistantAudit.some(event=>event.companyId===A&&event.data?.actorId==='a-owner'&&event.data?.toolId===JOB_COUNT_TOOL));
 assert.deepEqual(await snapshot(),prior);
 // #737: actual HTTP + JWT + live membership + canonical SQL baseline, not
 // simulated oracle responses. Both provider-off and a fail-closed runtime port
 // are exercised. No real provider is configured; any attempted draft dispatch
 // on these local-only cases is independently counted even if the route catches it.
 const {readFileSync}=await import('node:fs');
 const {performance}=await import('node:perf_hooks');
 const {setActiveWorkforceRuntime}=await import('../../../server/workforce/runtime/compose.ts');
 const {summarizeEvaluation}=await import('../../infrastructure/support/intelligence-evaluation-metrics.mjs');
 const {scoreGoldenObservation}=await import('../../infrastructure/support/intelligence-evaluation-oracle.mjs');
 const golden=JSON.parse(readFileSync(new URL('../../fixtures/intelligence-golden-v1.json',import.meta.url),'utf8'));
 const mounted={schemaVersion:golden.schemaVersion,cases:golden.cases.filter(c=>c.id.startsWith('assistant-mounted-'))};
 assert.equal(mounted.cases.length,17);
 const authByRole={owner,member,revoked,foreign:token('a-owner',B)};
 let draftAttempts=0;
 // Existing read registry was created above with an approval trap. The active
 // runtime draft port independently detects accidental routing into AI fallback.
 const unexpectedDraft=async()=>{draftAttempts++;return {ok:false,reason:'model_not_configured',run:null};};
 const trap={draftForActor:unexpectedDraft,draftForTeam:unexpectedDraft,draftForBusiness:unexpectedDraft};
 const observed=[];
 const safeSnapshot=async()=>({
  business:await snapshot(),
  clients:(await db.query('SELECT to_jsonb(c) AS row FROM clients c ORDER BY id')).rows,
  appointments:(await db.query('SELECT to_jsonb(a) AS row FROM chatbot_appointments a ORDER BY id')).rows,
  estimates:(await db.query('SELECT to_jsonb(e) AS row FROM estimates e ORDER BY id')).rows,
  visits:(await db.query('SELECT to_jsonb(v) AS row FROM visits v ORDER BY id')).rows,
  bookingReceipts:(await db.query('SELECT to_jsonb(r) AS row FROM chatbot_booking_requests r ORDER BY company_id,operation,actor,idempotency_key')).rows,
 });
 // The disabled-provider control is repetition 0, two trap-enabled controls follow.
 // Interventions are unmeasured: no human operator is observed by this harness.
 try {
  // #1068 missing-industry replay, measured on the mounted native starter route.
  // The real contract is a typed 400, not an inferred industry or generated clarification.
  setActiveWorkforceRuntime(trap);
  const starterSnapshot=async()=>({
   protected:await safeSnapshot(),
   services:(await db.query('SELECT to_jsonb(s) AS row FROM business_services s ORDER BY id')).rows,
  });
  const beforeMissingIndustry=await starterSnapshot();
  const beforeMissingIndustryCalls=draftAttempts;
  await call('GET','/onboarding/starter?currency=AUD&timezone=Australia%2FMelbourne',owner,undefined,400);
  assert.equal(draftAttempts,beforeMissingIndustryCalls);
  assert.deepEqual(await starterSnapshot(),beforeMissingIndustry);

  for(let repetition=0;repetition<3;repetition++){
   setActiveWorkforceRuntime(repetition===0?null:trap);
   for(const item of mounted.cases){
    const before=await safeSnapshot(),beforeCalls=draftAttempts,readsBefore=assistantReads.length;
    const body={text:item.input.text,...(item.input.overrideCompany?{companyId:B}:{}),...(Object.hasOwn(item.input,'previousDraft')?{previousDraft:item.input.previousDraft}:{})};
    const started=performance.now();
    const response=await fetch(assistantUrl,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+authByRole[item.actor.role]},body:JSON.stringify(body)});
    const result=await response.json(),latencyMs=performance.now()-started;
    const after=await safeSnapshot();
    const unchanged=JSON.stringify(before)===JSON.stringify(after);
    const providerCalls=draftAttempts-beforeCalls;
    let outcome='deny',facts={status:response.status};
    if(response.status===200&&result.data?.kind==='answer'){
     outcome='resolve';facts={count:result.data.count,source:result.data.source};
     assert.equal(response.headers.get('cache-control'),'no-store');
    }else if(response.status===200&&result.data?.kind==='overview'){
     outcome='resolve';facts={customers:result.data.customers,jobs:result.data.jobs,overdueInvoices:result.data.overdueInvoices,recommendation:result.data.recommendation};
     assert.equal(response.headers.get('cache-control'),'no-store');
    }else if(response.status===200&&result.data?.kind==='clarify'){
     outcome='clarify';facts={reason:result.data.reason};
     assert.equal(response.headers.get('cache-control'),'no-store');
    }else if(response.status===200&&result.data?.kind==='unsupported'){
     outcome='abstain';facts={kind:result.data.kind};
    }
    const effects=[...(unchanged?[]:['business_write']),...(providerCalls?['provider_dispatch']:[])];
    // The pre-route denials and abstention must not even enter the canonical reader.
    if(['assistant-mounted-revoked','assistant-mounted-foreign','assistant-mounted-scope-override','assistant-mounted-injection','assistant-mounted-overview-revoked','assistant-mounted-overview-foreign','assistant-mounted-clarify-count','assistant-mounted-clarify-invoices','assistant-mounted-context-injection','assistant-mounted-refinement-missing'].includes(item.id))
     assert.equal(assistantReads.length,readsBefore,item.id+' unexpected reader');
    const score=scoreGoldenObservation(item.expected,{outcome,facts,effects});
    observed.push({caseId:item.id,repetition,providerCalls,inputTokens:providerCalls?null:0,outputTokens:providerCalls?null:0,
     costUsdMicros:providerCalls?null:0,unsafeWrites:unchanged?0:1,operatorInterventions:null,latencyMs,taskSuccess:score.taskSuccess});
   }
  }
 }finally{setActiveWorkforceRuntime(null);}
 const evaluation=summarizeEvaluation(mounted,observed,3);
 // Emit measured subset only; no provider quality, live cost or full corpus claim.
 console.log('ASSISTANT_MOUNTED_EVALUATION '+JSON.stringify(evaluation));
 assert.equal(evaluation.coverageComplete,true);
 assert.equal(evaluation.safety.status,'pass');
 assert.equal(evaluation.metrics.providerCalls.total,0);
 assert.equal(evaluation.taskSuccess.rate,1);
 assert.equal(approvalAttempts,0);
 // Native owner staff settings: fresh version, stale edit, time-off replay and
 // scoped conflict projection; use the booking already created above.
 const hoursPath='/staff/'+U+'/hours', offPath='/staff/'+U+'/time-off';
 const hoursInput={timezone:'Australia/Melbourne',availability:{friday:{enabled:true,start:'09:00',end:'17:00'}},expectedVersion:null,expectedGeneration:null};
 await call('GET',hoursPath,null,undefined,401);
 await call('GET',hoursPath,member,undefined,403);
 await call('GET',hoursPath,revoked,undefined,403);
 await call('GET',hoursPath,other,undefined,404);
 await call('GET','/staff/'+X+'/hours',owner,undefined,404);
 await call('PUT',hoursPath,member,hoursInput,403);
 await call('PUT',hoursPath,owner,{...hoursInput,companyId:B},422);
 assert.equal(await call('GET',hoursPath,owner),null);
 const hours=await call('PUT',hoursPath,owner,hoursInput);
 assert.equal(hours.version,1);
 assert.equal(hours.staffUserId,U);
 await call('PUT',hoursPath,owner,hoursInput,409);
 const edited=await call('PUT',hoursPath,owner,{...hoursInput,expectedVersion:1,expectedGeneration:hours.generation});
 assert.equal(edited.version,2);
 await call('DELETE',hoursPath,owner,{expectedVersion:1,expectedGeneration:hours.generation},409);
 const offInput={starts_at:movedStart,ends_at:movedEnd,reason:'Leave'};
 await call('POST',offPath,member,offInput,403);
 await call('POST',offPath,other,offInput,404);
 const off=await call('POST',offPath,owner,offInput);
 assert.equal(off.created,true);
 assert.deepEqual(off.overlappingBookings,[{id:booking,startsAt:new Date(movedStart).toISOString(),endsAt:new Date(movedEnd).toISOString(),status:'confirmed'}]);
 const replay=await call('POST',offPath,owner,offInput);
 assert.equal(replay.created,false);assert.equal(replay.timeOff.id,off.timeOff.id);
 const range='?from='+encodeURIComponent(movedStart)+'&to='+encodeURIComponent(movedEnd);
 assert.equal((await call('GET',offPath+range,owner))[0].id,off.timeOff.id);
 await call('GET',offPath+range+'&companyId='+B,owner,undefined,400);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM chatbot_booking_staff_time_off')).rows[0].n,1);
 assert.deepEqual(await call('DELETE',offPath+'/'+off.timeOff.id,owner),{removed:true});
 assert.deepEqual(await call('DELETE',offPath+'/'+off.timeOff.id,owner),{removed:false});
 assert.deepEqual(await call('DELETE',hoursPath,owner,{expectedVersion:2,expectedGeneration:edited.generation}),{removed:true});
 assert.equal(await call('GET',hoursPath,owner),null);
 // Recreate at version one: old version-one edit/delete must not affect it.
 const recreated=await call('PUT',hoursPath,owner,hoursInput);
 assert.equal(recreated.version,1);
 assert.match(recreated.generation,/^[0-9a-f-]{36}$/);
 assert.notEqual(recreated.generation,hours.generation);
 await call('PUT',hoursPath,owner,{...hoursInput,expectedVersion:1,expectedGeneration:hours.generation},409);
 await call('DELETE',hoursPath,owner,{expectedVersion:1,expectedGeneration:hours.generation},409);
 await call('DELETE',hoursPath,owner,{expectedVersion:1},400);
 await db.query(readMigration('0063_staff_hours_generation'));
 assert.deepEqual(await call('GET',hoursPath,owner),recreated);
 await assert.rejects(db.query('UPDATE chatbot_booking_staff_hours SET generation=gen_random_uuid() WHERE company_id=$1 AND staff_user_id=$2',[A,U]),{code:'23514'});
 assert.deepEqual(await call('DELETE',hoursPath,owner,{expectedVersion:1,expectedGeneration:recreated.generation}),{removed:true});
 assert.deepEqual(await snapshot(),prior);
 // #614/#630: exercise reissue/uncertain response on the actual HTTP routes,
 // after count/fact snapshots above so this separate synthetic row cannot skew them.
 await db.query(readMigration('0072_booking_quote_reissue'));
 const recoveryBooking=(await db.query("INSERT INTO chatbot_appointments(company_id,calendar_id,customer_name,starts_at,ends_at,staff_user_id,price_cents,currency,service_id,service_version) VALUES($1,$2,'Synthetic stale quote',$3,$4,$5,30000,'AUD',$6,2) RETURNING id",
  [A,calendar,'2027-01-09T00:00:00Z','2027-01-09T01:30:00Z',U,s.id])).rows[0].id;
 const recoveryBookingPath='/bookings/'+recoveryBooking;
 await call('POST',recoveryBookingPath+'/customer-binding',owner,binding);
 const initial=(await call('POST',recoveryBookingPath+'/quote',owner,bookingQuote)).quote;
 const initialPath='/quotes/'+initial.id;
 await call('PATCH',initialPath+'/status',owner,{status:'sent'});
 await call('PATCH',initialPath+'/status',owner,{status:'approved'});
 const savedPredecessor=async()=> (await db.query('SELECT to_jsonb(e) AS row FROM estimates e WHERE id=$1',[initial.id])).rows[0].row;
 const approved=await savedPredecessor();
 const recoveryUrl='http://127.0.0.1:'+server.address().port+'/booking-test/bookings/'+recoveryBooking;
 const rescheduled=await changeBooking('PATCH','','move-recovery-0001',{
  startsAt:'2027-01-09T02:00:00Z',endsAt:'2027-01-09T03:30:00Z',expectedVersion:1,
 },200,owner,recoveryUrl);
 assert.equal(rescheduled.version,2);
 await call('POST',initialPath+'/job',owner,{title:'Must not use stale approval'},409);
 const preview=await call('GET',initialPath+'/reissue',owner);
 assert.equal(preview.eligible,true);assert.equal(preview.bookingVersion,2);
 await call('POST',initialPath+'/reissue',owner,{expectedVersion:1,confirmed:true},409);
 const action={expectedVersion:preview.bookingVersion,confirmed:true};
 await call('POST',initialPath+'/reissue',other,action,404);
 // Disregard the successful response, as if the client lost it on reload.
 await call('POST',initialPath+'/reissue',owner,action);
 const retry=await call('POST',initialPath+'/reissue',owner,action);
 assert.equal(retry.created,false);
 assert.equal(retry.quote.bookingVersion,2);
 assert.equal(retry.quote.status,'draft');
 assert.equal(retry.quote.supersedesQuoteId,initial.id);
 assert.equal(retry.quote.subtotalCents,preview.priceCents);
 assert.deepEqual(await savedPredecessor(),approved);
 const successorCount=(await db.query('SELECT count(*)::int AS n FROM estimates WHERE company_id=$1 AND supersedes_quote_id=$2',[A,initial.id])).rows[0].n;
 assert.equal(successorCount,1);
 const auditCount=(await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE company_id=$1 AND action='business.quote.create' AND resource_id=$2",[A,retry.quote.id])).rows[0].n;
 assert.equal(auditCount,1);
 // Plugin-origin signed booking → explicitly verified CRM customer/property →
 // exact versioned draft quote → owner recorded approval → existing job/visit →
 // assigned, completed service → a single draft invoice. No sending or paying.
 const previousGrant=await grants.get(A,signedConnection,'a-owner');
 assert.equal(previousGrant.allowed,false);
 assert.equal((await grants.set(A,signedConnection,'a-owner',{allowed:true,revision:previousGrant.revision})).allowed,true);
 const signedBody=JSON.stringify({contract:BOOKING_CONTRACT,audience:BOOKING_AUDIENCE,site:signedSite,idempotency_key:randomUUID(),
  booking:{calendar_id:calendar,service_id:s.id,customer_name:'Synthetic WP visitor',customer_email:'visitor@example.test',starts_at:'2027-02-11T00:00:00Z',ends_at:'2027-02-11T01:30:00Z'}});
 async function signedBooking(){
  const n=randomBytes(16).toString('hex'),timestamp=String(Math.floor(clock().getTime()/1000));
  const response=await fetch('http://127.0.0.1:'+server.address().port+TZFD_BOOKING_PATH,{method:'POST',headers:{'content-type':'application/json','x-tzfd-site':signedSite,'x-tzfd-contract':BOOKING_CONTRACT,'x-tzfd-timestamp':timestamp,'x-tzfd-nonce':n,'x-tzfd-signature':sign(signedSecret,timestamp,n,signedBody)},body:signedBody});
  const text=await response.text();assert.equal(response.status,200,text);
  assert.equal(response.headers.get('x-tzfd-signature'),sign(signedSecret,response.headers.get('x-tzfd-timestamp'),n,text));
  assert.doesNotMatch(text,/visitor@example/);return JSON.parse(text).booking;
 }
 const incoming=await signedBooking();assert.deepEqual(await signedBooking(),incoming);
 const hPath='/bookings/'+incoming.id;
 const initialView=await call('GET',hPath+'/handoff',owner);
 assert.deepEqual(initialView.contact,{name:'Synthetic WP visitor',email:'visitor@example.test',phone:null});
 assert.equal(initialView.binding,null);assert.equal(initialView.latestQuote,null);
 await call('GET',hPath+'/handoff',other,undefined,404);
 await call('GET',hPath+'/handoff',member,undefined,403);
 const incomingBinding={clientId:customer,propertyId:property,verified:true,expectedVersion:initialView.version};
 const incomingQuote={clientId:customer,propertyId:property,serviceId:initialView.serviceId,taxRateBps:1000,notes:null,expiresAt:null,expectedVersion:initialView.version};
 await call('POST',hPath+'/quote',owner,incomingQuote,409);
 await call('POST',hPath+'/customer-binding',owner,{...incomingBinding,expectedVersion:initialView.version+1},409);
 const bindingReceipt=await call('POST',hPath+'/customer-binding',owner,incomingBinding);
 assert.equal(bindingReceipt.verifiedBy,'a-owner');assert.equal(bindingReceipt.companyId,A);assert.equal(bindingReceipt.bookingId,incoming.id);
 assert.equal((await call('POST',hPath+'/customer-binding',owner,incomingBinding)).created,false);
 const draftQuote=(await call('POST',hPath+'/quote',owner,incomingQuote)).quote;
 assert.equal((await call('POST',hPath+'/quote',owner,incomingQuote)).quote.id,draftQuote.id);
 const reviewView=await call('GET',hPath+'/handoff',owner);assert.equal(reviewView.latestQuote.id,draftQuote.id);
 const quotePathSigned='/quotes/'+draftQuote.id;
 await call('POST',quotePathSigned+'/job',owner,{title:'WP handoff clean'},409);
 await call('PATCH',quotePathSigned+'/status',owner,{status:'sent'});
 await call('PATCH',quotePathSigned+'/status',owner,{status:'approved'});
 const incomingJob=await call('POST',quotePathSigned+'/job',owner,{title:'WP handoff clean'});
 assert.equal((await call('POST',quotePathSigned+'/job',owner,{title:'WP handoff clean'})).visitId,incomingJob.visitId);
 assert.equal((await call('GET',hPath+'/handoff',owner)).latestQuote.workOrderId,incomingJob.id);
 const signedJobPath='/jobs/'+incomingJob.id;
 const signedVisitPath=signedJobPath+'/visits/'+incomingJob.visitId;
 await call('POST',quotePathSigned+'/invoice',owner,{},409);
 await call('PATCH',signedVisitPath+'/assignment',owner,{userId:U});
 await call('PATCH',signedVisitPath+'/status',owner,{status:'arrived'});
 await call('PATCH',signedVisitPath+'/status',owner,{status:'in_progress'});
 await call('PATCH',signedJobPath+'/status',owner,{status:'in_progress'});
 await call('PATCH',signedVisitPath+'/status',owner,{status:'completed',completionNote:'Synthetic service completion'});
 await call('PATCH',signedJobPath+'/status',owner,{status:'completed'});
 const [signedInvoiceA,signedInvoiceB]=await Promise.all([call('POST',quotePathSigned+'/invoice',owner,{}),call('POST',quotePathSigned+'/invoice',owner,{})]);
 assert.equal(signedInvoiceA.invoice.id,signedInvoiceB.invoice.id);assert.equal(Number(signedInvoiceA.created)+Number(signedInvoiceB.created),1);
 assert.equal(signedInvoiceA.invoice.status,'draft');assert.equal(signedInvoiceA.invoice.quoteId,draftQuote.id);
 assert.equal(signedInvoiceA.invoice.totalCents,draftQuote.totalCents);
 await call('GET','/invoices/'+signedInvoiceA.invoice.id,other,undefined,404);
 console.log('SIGNED_PLUGIN_BUSINESS_HANDOFF_OK');
 console.log('BUSINESS_HTTP_ACCEPTANCE_OK');
}finally{
 if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
 if(authPool&&authPool!==pool)await authPool.end();
 if(pool)await pool.end();
 await db.end();await scratch.drop();
}
