import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import pg from 'pg';
import {withTenant} from '../../server/infrastructure/database/tenant-context.ts';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {issueEquipment,returnEquipment,listEquipmentCustody} from '../../server/modules/business/asset-custody-store.mjs';
import {isUnchangedBusinessRow} from '../../server/modules/business/business-mutation-result.mjs';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
// Registered migration: exercise the real trigger and restricted role on disposable PostgreSQL.
test('equipment custody: replay, competing issue, parent scope, damage hold and tenant isolation',{skip:!enabled,timeout:90000},async()=>{
 const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url,max:4});
 try{
  await db.connect();await ensureRestrictedRole(db);
  await db.query("CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false); CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text,created_at timestamp NOT NULL DEFAULT now());");
  for(const m of ['0010c_chatbot','0014_workforce_tool_tables','0017_user_company_memberships','0041_company_invitations','0044_clients_properties','0046_business_services','0047_quote_job_foundation','0048_service_invoices','0049_job_visits','0050_business_api_authority','0082_business_assets_fleet'])await db.query(readMigration(m));
  const migration=readFileSync(new URL('../../migrations/0101_asset_fleet_native_integration.sql',import.meta.url),'utf8');await db.query(migration);await db.query(migration);
  await db.query("GRANT USAGE ON SCHEMA public TO desk_app; INSERT INTO companies(id,name) VALUES('"+A+"','A'),('"+B+"','B')");
  async function job(co){const client=(await db.query("INSERT INTO clients(company_id,name) VALUES($1,'Custody customer') RETURNING id",[co])).rows[0].id;return (await db.query("INSERT INTO work_orders(company_id,client_id,title,status,currency,total_cents) VALUES($1,$2,'Cleaning','scheduled','AUD',100) RETURNING id",[co,client])).rows[0].id;}
  const j=await job(A),other=await job(A),foreign=await job(B),asset=randomUUID();
  const visit=(await db.query("INSERT INTO visits(company_id,work_order_id,scheduled_start,scheduled_end) VALUES($1,$2,now(),now()+interval '1 hour') RETURNING id",[A,j])).rows[0].id;
  await db.query("INSERT INTO business_assets(company_id,id,asset_type,name,condition_state,lifecycle_state) VALUES($1,$2,'equipment','Extractor','good','registered')",[A,asset]);
  const scope=(co,fn)=>withTenant(pool,co,fn,{appRole:'desk_app'});
  const state=async()=> (await db.query('SELECT lifecycle_state,condition_state,version FROM business_assets WHERE company_id=$1 AND id=$2',[A,asset])).rows[0];
  const issue={id:randomUUID(),jobId:j,visitId:visit,expectedVersion:1};
  assert.equal(await scope(A,c=>issueEquipment(c,A,asset,{...issue,jobId:other})),null);
  assert.equal(await scope(A,c=>issueEquipment(c,A,asset,{...issue,jobId:foreign})),null);
  const attempts=await Promise.all([scope(A,c=>issueEquipment(c,A,asset,issue)),scope(A,c=>issueEquipment(c,A,asset,{...issue,id:randomUUID()}))]);
  assert.equal(attempts.filter(Boolean).length,1);
  const winning=attempts.find(Boolean);const replay={...issue,id:winning.id};
  assert.equal(isUnchangedBusinessRow(await scope(A,c=>issueEquipment(c,A,asset,replay))),true);
  assert.deepEqual(await state(),{lifecycle_state:'assigned',condition_state:'good',version:2});
  await assert.rejects(scope(A,c=>c.query("UPDATE public.business_assets SET lifecycle_state='available',version=version+1 WHERE company_id=$1 AND id=$2",[A,asset])),{code:'23514'});
  await assert.rejects(scope(A,c=>c.query("UPDATE public.business_assets SET condition_state='fair' WHERE company_id=$1 AND id=$2",[A,asset])),{code:'23514'});
  const ret={id:winning.id,commandId:randomUUID(),expectedVersion:2,conditionState:'damaged'};
  assert.equal(await scope(B,c=>returnEquipment(c,B,asset,ret)),null);
  assert.ok(await scope(A,c=>returnEquipment(c,A,asset,ret)));
  assert.equal(isUnchangedBusinessRow(await scope(A,c=>returnEquipment(c,A,asset,ret))),true);
  assert.equal(await scope(A,c=>returnEquipment(c,A,asset,{...ret,conditionState:'good'})),null);
  assert.deepEqual(await state(),{lifecycle_state:'damaged',condition_state:'damaged',version:3});
  await assert.rejects(scope(A,c=>c.query("UPDATE public.business_assets SET lifecycle_state='assigned' WHERE company_id=$1 AND id=$2",[A,asset])),{code:'23514'});
  assert.equal(await scope(A,c=>issueEquipment(c,A,asset,{...issue,id:randomUUID(),expectedVersion:3})),null);
  assert.equal((await scope(A,c=>listEquipmentCustody(c,A,asset))).rows.length,1);
  assert.equal((await scope(B,c=>listEquipmentCustody(c,B,asset))).rows.length,0);
  await assert.rejects(scope(A,c=>c.query('DELETE FROM public.business_asset_custody WHERE company_id=$1',[A])),{code:'42501'});
  const down=readFileSync(new URL('../../migrations/0101_asset_fleet_native_integration.down.sql',import.meta.url),'utf8');
  await assert.rejects(db.query(down),{code:'55000'});await db.query('ROLLBACK');
  assert.equal((await scope(A,c=>listEquipmentCustody(c,A,asset))).rows.length,1);
  assert.deepEqual(await state(),{lifecycle_state:'damaged',condition_state:'damaged',version:3});
 }finally{await pool.end();await db.end();await scratch.drop();}
});
