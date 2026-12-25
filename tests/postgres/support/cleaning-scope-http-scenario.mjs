import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './tenancy-migration-chain.mjs';
import {co as company,config,id,service} from '../../business/cleaning-scope-fixtures.mjs';

assert.ok(enabled,'Disposable PostgreSQL required');
const foreignCompany=id(50),foreignService=id(51),template=id(8);
const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url});
let server,pool,authPool;
try{
 await db.connect();
 await ensureRestrictedRole(db);
 await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
 CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
 for(const migration of ['0010c_chatbot','0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0046_business_services','0047_quote_job_foundation','0048_service_invoices','0097_service_invoice_payment_reversals','0049_job_visits','0050_business_api_authority'])await db.query(readMigration(migration));
 await db.query(readMigration('candidates/DRAFT_cleaning_scope'));
 await db.query(readMigration('candidates/DRAFT_cleaning_scope'));
 await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')",[company,foreignCompany]);
 await db.query("INSERT INTO users(id) VALUES('a-owner'),('a-admin'),('a-member'),('b-owner')");
 await db.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('a-owner',$1,'owner'),('a-admin',$1,'admin'),('a-member',$1,'member'),('b-owner',$2,'owner')",[company,foreignCompany]);
 await db.query("INSERT INTO business_services(id,company_id,name,pricing_mode,rate_cents,currency,duration_minutes) VALUES($1,$2,'Cleaning','fixed',10000,'AUD',60),($3,$4,'Other cleaning','fixed',20000,'AUD',60)",[service.id,company,foreignService,foreignCompany]);
 await db.query("INSERT INTO inventory_items(company_id,name,quantity) VALUES($1,'Synthetic supplies',5)",[company]);

 process.env.DATABASE_URL=scratch.url;
 process.env.NODE_ENV='test';
 process.env.JWT_SECRET='disposable-cleaning-scope-test-secret';
 process.env.DESK_APP_DB_ROLE='desk_app';
 delete process.env.AUTH_DATABASE_URL;
 delete process.env.AUTH_SECRETS_ISOLATED;
 delete process.env.CLEANING_SCOPE_ENABLED;
 const database=await import('../../../server/db.ts');
 pool=database.pool;
 authPool=database.authPool;
 const {generateShortAccessToken}=await import('../../../server/middleware/auth.ts');
 const {registerCleaningScopeRoutes}=await import('../../../server/routes/core/cleaning-scope-routes.ts');
 const app=express(),disabled=express();
 registerCleaningScopeRoutes(disabled);
 disabled.use((_req,res)=>res.status(404).json({error:'Not mounted'}));
 app.use('/disabled',disabled);
 app.use(express.json());
 process.env.CLEANING_SCOPE_ENABLED='true';
 registerCleaningScopeRoutes(app);
 server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
 const root='http://127.0.0.1:'+server.address().port;
 const prefix='/api/desk/business/cleaning-scope';
 const owner=generateShortAccessToken('a-owner','admin',company);
 const admin=generateShortAccessToken('a-admin','admin',company);
 const member=generateShortAccessToken('a-member','admin',company);
 const other=generateShortAccessToken('b-owner','admin',foreignCompany);
 async function request(path,token,status=200,body){
  const response=await fetch(root+path,{method:body===undefined?'GET':'POST',headers:{...(token?{authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
  const json=await response.json();
  assert.equal(response.status,status,path+' '+JSON.stringify(json));
  if(!path.startsWith('/disabled'))assert.equal(response.headers.get('cache-control'),'no-store');
  return json.data;
 }

 const services=prefix+'/services';
 const templates=services+'/'+service.id+'/templates';
 const preview=templates+'/'+template+'/preview';
 const syntheticTasks=config.tasks.map(row=>row.id===id(3)?{...row,quantity:2}:row);
 const syntheticMaterials=[
  {id:id(9),taskId:id(3),name:'Synthetic base supply',unit:'each',quantityMilli:1500,inclusion:'included'},
  {id:id(10),taskId:id(6),name:'Synthetic optional supply',unit:'each',quantityMilli:500,inclusion:'included'},
 ];
 const plannedMaterial=(material,multiplier)=>({...material,quantityMilli:material.quantityMilli*multiplier,reservationAuthorized:false,purchaseAuthorized:false});
 // Published learner reference names remain metadata, not reviewed operational or material authority.
 const academyReference={lessonId:'F18-L01',publication:'e375c7fdce29da8e56b50598b021e025a523c39258d3909e16a9c233a72fb27b',referenceKeys:['equipment.assigned_items','materials.approved_products','materials.sds_links','materials.storage_procedure']};
 const revision={id:id(7),templateId:template,expectedVersion:0,serviceVersion:1,config:{...config,tasks:syntheticTasks,materials:syntheticMaterials}};
 const premium={version:1,tier:'premium',frequency:'weekly',extras:[id(6)]};
 await request('/disabled'+services,owner,404);
 await request(services,null,401);
 await request(services,member,403);
 assert.deepEqual((await request(services,admin)).rows.map(row=>row.id),[service.id]);
 assert.deepEqual((await request(services,other)).rows.map(row=>row.id),[foreignService]);
 await request(templates,other,404);
 await request(templates,admin,403,revision);

 await request(templates,owner,400,{...revision,config:{...revision.config,academyReference}});
 const published=await request(templates,owner,200,revision);
 assert.equal(published.id,revision.id);
 assert.equal(published.version,1);
 assert.equal((await request(templates,owner,200,revision)).id,revision.id);
 await request(templates,owner,409,{...revision,config:{...revision.config,name:'Changed replay'}});
 const budget=await request(preview,admin,200,{...premium,tier:'budget',extras:[]});
 assert.deepEqual(budget.selectedTasks.map(row=>row.id),[id(3)]);
 assert.equal(budget.price.subtotalCents,9000);
 assert.deepEqual(budget.materials,[plannedMaterial(syntheticMaterials[0],2)]);
 const result=await request(preview,admin,200,premium);
 assert.deepEqual(result.selectedTasks.map(row=>row.id),[id(3),id(4),id(5),id(6)]);
 assert.deepEqual(result.price,{currency:'AUD',baseCents:10000,extraCents:3500,scopedCents:13500,discountCents:1350,minimumApplied:false,subtotalCents:12150,durationMinutes:60,taxCents:null,totalCents:null});
 assert.equal(result.planningOnly,true);
 assert.equal(result.quoteCreated,false);
 assert.equal(result.taxVerified,false);
 assert.deepEqual(result.materials,[plannedMaterial(syntheticMaterials[0],2),plannedMaterial(syntheticMaterials[1],1)]);
 await request(preview,admin,400,{...premium,academyReference});
 assert.deepEqual(await request(preview,admin,200,premium),result);
 await request(preview,other,404,premium);
 await request(preview,admin,409,{...premium,version:2});
 await db.query('UPDATE business_services SET version=2 WHERE company_id=$1 AND id=$2',[company,service.id]);
 await request(preview,admin,409,premium);

 const counts=await db.query(`SELECT
 (SELECT count(*)::int FROM public.cleaning_scope_revisions) AS revisions,
 (SELECT count(*)::int FROM public.audit_logs WHERE action='business.cleaning_scope.revision') AS publication_audits,
 (SELECT count(*)::int FROM public.audit_logs) AS all_audits,
 (SELECT count(*)::int FROM public.estimates) AS quotes,
 (SELECT count(*)::int FROM public.service_invoices) AS invoices,
 (SELECT count(*)::int FROM public.service_invoice_payments) AS payments,
 (SELECT quantity::text FROM public.inventory_items WHERE company_id=$1) AS stock`,[company]);
 assert.deepEqual(counts.rows[0],{revisions:1,publication_audits:1,all_audits:1,quotes:0,invoices:0,payments:0,stock:'5.000'});
 console.log('CLEANING_SCOPE_MATERIAL_PLANNING_BOUNDARY_OK');
 console.log('CLEANING_SCOPE_HTTP_ACCEPTANCE_OK');
}finally{
 if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
 if(authPool&&authPool!==pool)await authPool.end();
 if(pool)await pool.end();
 await db.end();
 await scratch.drop();
}
