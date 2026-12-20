import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {withTenant} from '../../server/infrastructure/database/tenant-context.ts';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {businessHandler} from '../../server/modules/business/business-http.mjs';
import {listInventory,createInventory,recordStockCount} from '../../server/modules/business/procurement/inventory-store.mjs';
import {listJobMaterials,addJobMaterial,recordJobMaterialStatus} from '../../server/modules/business/procurement/job-material-store.mjs';
import {createPurchaseDraft,cancelPurchaseDraft} from '../../server/modules/business/procurement/purchase-order-store.mjs';
import {listSupplierBills,recordSupplierBill} from '../../server/modules/business/procurement/supplier-bill-store.mjs';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',I='33333333-3333-4333-8333-333333333333',L='55555555-5555-4555-8555-555555555555',O='66666666-6666-4666-8666-666666666666',R='77777777-7777-4777-8777-777777777777',D='88888888-8888-4888-8888-888888888888';
test('candidate procurement migration: real tenant role, four canonical tables, replay, CAS, audit and no payment',{skip:enabled?false:'requires disposable PostgreSQL'},async()=>{
 const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url,max:4});
 await db.connect();try{
  await ensureRestrictedRole(db);
  await db.query("CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false)");
  await db.query('CREATE TABLE user_company_memberships(user_id varchar NOT NULL REFERENCES users(id),company_id uuid NOT NULL,role text NOT NULL,PRIMARY KEY(user_id,company_id))');
  await db.query("CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid NOT NULL,user_id varchar REFERENCES users(id),action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text)");
  for(const m of ['0014_workforce_tool_tables','0044_clients_properties','0046_business_services','0047_quote_job_foundation','0050_business_api_authority'])await db.query(readMigration(m));
  await db.query("INSERT INTO companies(id,name) VALUES($1,'A'),($2,'B')",[A,B]);
  await db.query("INSERT INTO users(id) VALUES('alice'),('bob'),('carol')");
  await db.query("INSERT INTO user_company_memberships VALUES('alice',$1,'owner'),('bob',$2,'owner'),('carol',$1,'member')",[A,B]);
  const customer=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Customer') RETURNING id",[A])).rows[0].id;
  const job=(await db.query("INSERT INTO work_orders(company_id,client_id,title,status,total_cents,currency) VALUES($1,$2,'Clean','draft',11000,'AUD') RETURNING id",[A,customer])).rows[0].id;
  await db.query("INSERT INTO job_material_lines(id,company_id,work_order_id,name,sku,unit_label,quantity,status,source) VALUES($1,$2,$3,'Other label',' c1 ','EACH',9,'not_needed','manual')",[D,A,job]);
  await db.query(readMigration('candidates/DRAFT_procurement_authority'));
  await db.query(readMigration('candidates/DRAFT_procurement_authority'));
  const scope=(co,fn)=>withTenant(pool,co,fn,{appRole:'desk_app'});
  const call=async(co,actor,body,run)=>{
   const res={code:0,body:null,status(n){this.code=n;return this;},json(v){this.body=v;return this;}};
   await businessHandler({transact:scope,parse:()=>body,run})({user:{id:actor,companyId:co}},res);return res;
  };
  for(const table of ['inventory_items','job_material_lines','purchase_orders','supplier_bills','job_material_create_receipts']){
   const privileges=(await scope(A,c=>c.query("SELECT has_table_privilege($1,'INSERT') AS insert_ok,has_table_privilege($1,'UPDATE') AS update_ok,has_table_privilege($1,'DELETE') AS delete_ok",[table]))).rows[0];
   assert.deepEqual(privileges,{insert_ok:false,update_ok:false,delete_ok:false},table);
  }
  const stock={id:I,name:'Cloth',sku:'C1',unitLabel:'each',quantity:'1.125',reorderLevel:'2'};
  const save=(co,actor,input)=>call(co,actor,input,(c,k,i,a)=>createInventory(c,k,a,i));
  assert.equal((await save(A,'carol',stock)).code,403);
  const first=await save(A,'alice',stock);assert.equal(first.code,200);
  assert.equal((await save(A,'alice',stock)).code,200);
  assert.equal((await save(A,'alice',{...stock,name:'Different'})).code,409);
  assert.equal((await save(B,'bob',stock)).code,409);
  const before=await scope(A,c=>listInventory(c,A));assert.equal(before.rows.length,1);
  const count=quantity=>call(A,'alice',{id:I,quantity,revision:before.rows[0].revision},(c,k,i,a)=>recordStockCount(c,k,a,i));
  const race=await Promise.all([count('2.125'),count('3.125')]);assert.deepEqual(race.map(x=>x.code).sort(),[200,409]);
  const line={id:L,jobId:job,name:'Cloth',sku:'C1',unitLabel:'each',quantity:'1'};
  const add=(co,actor,input)=>call(co,actor,input,(c,k,i,a)=>addJobMaterial(c,k,a,i));
  assert.equal((await add(A,'carol',line)).code,403);
  // Current tenant/actor enforced in the function, and a later refusal rolls back both native records.
  await assert.rejects(scope(A,c=>addJobMaterial(c,A,'carol',line)),{code:'42501'});
  await assert.rejects(scope(A,async c=>{
   assert.equal((await addJobMaterial(c,A,'alice',line)).id,L);
   throw new Error('fixture rollback');
  }),/fixture rollback/);
  assert.equal((await db.query('SELECT count(*)::integer AS n FROM job_material_lines WHERE id=$1',[L])).rows[0].n,0);
  assert.equal((await db.query('SELECT count(*)::integer AS n FROM job_material_create_receipts WHERE material_id=$1',[L])).rows[0].n,0);
  await db.query(`CREATE FUNCTION fail_fixture_material_audit() RETURNS trigger LANGUAGE plpgsql AS $fixture$
   BEGIN IF NEW.action='business.job_material.create' THEN RAISE EXCEPTION 'fixture audit refused' USING ERRCODE='42501'; END IF; RETURN NEW; END
   $fixture$;
   CREATE TRIGGER fail_fixture_material_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION fail_fixture_material_audit()`);
  await assert.rejects(scope(A,c=>addJobMaterial(c,A,'alice',line)),{code:'42501'});
  assert.equal((await db.query('SELECT count(*)::integer AS n FROM job_material_lines WHERE id=$1',[L])).rows[0].n,0);
  assert.equal((await db.query('SELECT count(*)::integer AS n FROM job_material_create_receipts WHERE material_id=$1',[L])).rows[0].n,0);
  await db.query('DROP TRIGGER fail_fixture_material_audit ON audit_logs; DROP FUNCTION fail_fixture_material_audit()');
  const [firstMaterial,racedMaterial]=await Promise.all([add(A,'alice',line),add(A,'alice',line)]);
  assert.equal(firstMaterial.code,200);assert.equal(racedMaterial.code,200);
  assert.deepEqual(racedMaterial.body,firstMaterial.body);
  assert.deepEqual((await add(A,'alice',line)).body,firstMaterial.body);
  assert.equal(await scope(B,c=>listJobMaterials(c,B,job)),null);
  assert.equal((await add(B,'bob',{...line,id:O})).code,404);
  await assert.rejects(scope(B,c=>addJobMaterial(c,A,'alice',line)),{code:'42501'});
  assert.equal((await scope(B,c=>c.query('SELECT * FROM public.job_material_create_receipts'))).rows.length,0);
  await assert.rejects(scope(A,c=>c.query('UPDATE public.job_material_create_receipts SET intent=intent')),{code:'42501'});
  const materials=await scope(A,c=>listJobMaterials(c,A,job));assert.equal(materials.rows[0].availability.status,'recorded_stock_sufficient');
  assert.equal((await call(A,'alice',{id:L,jobId:job,status:'on_truck',revision:materials.rows[0].revision},(c,k,i,a)=>recordJobMaterialStatus(c,k,a,i))).code,200);
  assert.deepEqual((await add(A,'alice',line)).body,firstMaterial.body);
  // A direct legacy fixture is excluded by the search and page, but not stock demand.
  await db.query("UPDATE job_material_lines SET status='needed' WHERE id=$1",[D]);
  const aggregate=await scope(A,c=>listJobMaterials(c,A,job,{search:'Cloth',limit:1}));
  assert.equal(aggregate.rows[0].availability.status,'recorded_stock_shortfall');
  assert.equal(aggregate.rows[0].availability.reservationAuthorized,false);
  assert.equal((await add(A,'alice',{...line,id:D,name:'Other label',sku:'c1',unitLabel:'EACH',quantity:'9'})).code,409);
  await db.query("UPDATE work_orders SET status='completed' WHERE id=$1",[job]);
  assert.deepEqual((await add(A,'alice',line)).body,firstMaterial.body);
  assert.equal((await add(A,'alice',{...line,quantity:'2'})).code,409);
  assert.equal((await add(A,'alice',{...line,id:O})).code,409);
  assert.equal((await db.query("SELECT count(*)::integer AS n FROM audit_logs WHERE action='business.job_material.create'")).rows[0].n,1);
  const order=await call(A,'alice',{id:O,supplierName:'Supply'},(c,k,i,a)=>createPurchaseDraft(c,k,a,i));assert.equal(order.code,200);
  const cancel=await call(A,'alice',{id:D,supplierName:'Supply'},(c,k,i,a)=>createPurchaseDraft(c,k,a,i));assert.equal(cancel.code,200);
  assert.equal((await call(A,'alice',{id:D,revision:cancel.body.data.revision},(c,k,i,a)=>cancelPurchaseDraft(c,k,a,i))).code,200);
  const bill={id:R,supplierName:'Supply',billNumber:'B-1',amountCents:100,purchaseOrderId:O};
  const receive=(co,actor,input)=>call(co,actor,input,(c,k,i,a)=>recordSupplierBill(c,k,a,i));
  assert.equal((await receive(A,'alice',bill)).code,200);assert.equal((await receive(A,'alice',bill)).code,200);
  assert.equal((await receive(A,'alice',{...bill,id:D})).code,409);
  assert.equal((await receive(B,'bob',bill)).code,409);
  const bills=await scope(A,c=>listSupplierBills(c,A));assert.equal(bills.rows[0].review.paymentAuthorized,false);
  assert.equal((await scope(B,c=>c.query('SELECT * FROM inventory_items'))).rows.length,0);
  assert.equal((await scope(B,c=>c.query('SELECT * FROM supplier_bills'))).rows.length,0);
  await assert.rejects(scope(B,c=>c.query('UPDATE public.inventory_items SET company_id=$1 WHERE id=$2 RETURNING id',[B,I])),{code:'42501'});
  await assert.rejects(scope(A,c=>c.query("SELECT public.business_append_procurement_audit($1,'alice','supplier_bill.record',$2)",[A,R])),{code:'42501'});
  assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n,8);
  assert.equal((await db.query("SELECT status FROM supplier_bills WHERE id=$1",[R])).rows[0].status,'received');
  await db.query("UPDATE purchase_orders SET status='sent' WHERE id=$1",[O]);
  assert.equal((await call(A,'alice',{id:O,revision:order.body.data.revision},(c,k,i,a)=>cancelPurchaseDraft(c,k,a,i))).code,409);
  assert.equal((await db.query("SELECT status FROM purchase_orders WHERE id=$1",[O])).rows[0].status,'sent');
 }finally{await pool.end();await db.end();await scratch.drop();}
});
