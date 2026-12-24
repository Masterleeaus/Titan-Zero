import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import pg from 'pg';
import {withTenant} from '../../server/infrastructure/database/tenant-context.ts';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {registerAsset} from '../../server/modules/business/asset-register.mjs';
import {readMaintenancePlans,writeMaintenancePlan} from '../../server/modules/business/fleet-maintenance-plan.mjs';
import {isUnchangedBusinessRow} from '../../server/modules/business/business-mutation-result.mjs';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
// Exercise the registered migration in a disposable database; no production activation.
test('fleet configuration candidate: migration replay, restricted revisions, exact replay, foreign tenant and vehicle guard',{skip:!enabled},async()=>{
 const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url,max:4});
 try{
  await db.connect();await ensureRestrictedRole(db);
  await db.query('CREATE TABLE companies(id uuid PRIMARY KEY,name text NOT NULL)');
  await db.query("CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false)");
  await db.query('CREATE TABLE user_company_memberships(user_id varchar NOT NULL REFERENCES users(id),company_id uuid NOT NULL,role text NOT NULL,PRIMARY KEY(user_id,company_id))');
  await db.query('CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid NOT NULL,user_id varchar REFERENCES users(id),action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text)');
  // Minimal parent fixtures for combined custody foreign keys; custody suite exercises actual job migrations.
  await db.query('CREATE TABLE work_orders(company_id uuid NOT NULL,id uuid NOT NULL,PRIMARY KEY(company_id,id)); CREATE TABLE visits(company_id uuid NOT NULL,id uuid NOT NULL,PRIMARY KEY(company_id,id));');
  await db.query(readMigration('0050_business_api_authority'));await db.query(readMigration('0082_business_assets_fleet'));
  const migration=readFileSync(new URL('../../migrations/0101_asset_fleet_native_integration.sql',import.meta.url),'utf8');
  const down=readFileSync(new URL('../../migrations/0101_asset_fleet_native_integration.down.sql',import.meta.url),'utf8');
  await db.query(migration);await db.query(migration);
  await db.query(down);
  assert.equal((await db.query("SELECT to_regclass('public.business_asset_custody') AS custody")).rows[0].custody,null);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name IN ('business_vehicle_schedules','business_vehicle_renewals') AND column_name IN ('version','last_command_id')")).rows[0].n,0);
  assert.equal((await db.query("SELECT has_column_privilege('desk_app','public.business_vehicle_schedules','active','UPDATE') AS can_write")).rows[0].can_write,false);
  assert.match((await db.query("SELECT pg_get_functiondef('public.business_append_audit(uuid,text,text,uuid)'::regprocedure) AS body")).rows[0].body,/business\.payment\.reverse/);
  await db.query(migration);
  // A table-only ACL check misses inherited column-specific authority.
  // Each synthetic inherited grant must refuse reapplication atomically,
  // including grant option on an otherwise permitted column.
  const excessRole='asset_excess_'+randomUUID().replace(/-/g,'');
  await db.query(`CREATE ROLE ${excessRole} NOLOGIN`);
  await db.query(`GRANT ${excessRole} TO desk_app`);
  try{
    for(const [grant,revoke] of [
      [`GRANT UPDATE(asset_id) ON public.business_vehicle_schedules TO ${excessRole}`,`REVOKE UPDATE(asset_id) ON public.business_vehicle_schedules FROM ${excessRole}`],
      [`GRANT INSERT(version) ON public.business_vehicle_schedules TO ${excessRole}`,`REVOKE INSERT(version) ON public.business_vehicle_schedules FROM ${excessRole}`],
      [`GRANT UPDATE(active) ON public.business_vehicle_schedules TO ${excessRole} WITH GRANT OPTION`,`REVOKE UPDATE(active) ON public.business_vehicle_schedules FROM ${excessRole}`],
      [`GRANT REFERENCES(id) ON public.business_asset_custody TO ${excessRole}`,`REVOKE REFERENCES(id) ON public.business_asset_custody FROM ${excessRole}`],
    ]){
      await db.query(grant);
      try{
        await assert.rejects(db.query(migration),error=>error.message.includes('Unexpected desk_app asset configuration column privileges'));
      }finally{await db.query('ROLLBACK');await db.query(revoke);}
    }
  }finally{
    await db.query(`REVOKE ${excessRole} FROM desk_app`);
    await db.query(`DROP OWNED BY ${excessRole}`);
    await db.query(`DROP ROLE ${excessRole}`);
  }
  await db.query(migration);
  await db.query('GRANT USAGE ON SCHEMA public TO desk_app');
  await db.query("INSERT INTO companies VALUES($1,'A'),($2,'B')",[A,B]);
  await db.query("INSERT INTO users(id) VALUES('owner'),('staff'),('outsider')");
  await db.query("INSERT INTO user_company_memberships VALUES('owner',$1,'owner'),('staff',$1,'member'),('outsider',$2,'owner')",[A,B]);
  const scope=(co,fn)=>withTenant(pool,co,fn,{appRole:'desk_app'}),van=randomUUID(),tool=randomUUID();
  await scope(A,c=>registerAsset(c,A,van,{assetType:'vehicle',name:'Van',conditionState:'good'}));
  await scope(A,c=>registerAsset(c,A,tool,{assetType:'tool',name:'Tool',conditionState:'good'}));
  const plan={serviceType:'oil_change',intervalKm:10000,intervalMonths:6,isActive:true,expectedVersion:0,commandId:randomUUID()};
  const save=(input,actor='owner',hold=null)=>scope(A,async c=>{
   // Mirror existing businessHandler: role check, command, receipt in one transaction.
   const role=(await c.query('SELECT public.business_actor_role($1,$2) AS role',[A,actor])).rows[0]?.role;
   if(!['owner','admin'].includes(role))throw Error('Role denied');
   const row=await writeMaintenancePlan(c,A,van,'schedule',input);
   if(row&&!isUnchangedBusinessRow(row))await c.query('SELECT public.business_append_audit($1,$2,$3,$4)',[A,actor,'business.fleet.schedule.configure',van]);
   if(hold)await hold();
   return row;
  });
  let ready,release;
  const readySignal=new Promise(r=>{ready=r;}),releaseSignal=new Promise(r=>{release=r;});
  const held=save(plan,'owner',async()=>{ready();await releaseSignal;});
  await readySignal;
  let settled=false;
  const rollback=db.query(down).then(()=>{settled=true;return null;},e=>{settled=true;return e;});
  try{await new Promise(r=>setTimeout(r,100));assert.equal(settled,false,'rollback must wait for in-flight configuration');}finally{release();}
  const created=await held;
  const refused=await rollback;assert.equal(refused?.code,'55000');await db.query('ROLLBACK');assert.equal(created.version,1);assert.equal(created.intervalKm,10000);
  const replay=await save(plan);assert.equal(isUnchangedBusinessRow(replay),true);
  assert.equal(await save({...plan,intervalKm:20000}),null);
  await assert.rejects(save({...plan,expectedVersion:1,commandId:randomUUID()},'staff'),/Role denied/);
  const revised=await save({...plan,intervalKm:12000,expectedVersion:1,commandId:randomUUID()});assert.equal(revised.version,2);
  assert.equal(await save(plan),null);
  const renewal={renewalType:'registration',dueOn:'2028-02-29',isActive:true,expectedVersion:0,commandId:randomUUID()};
  const renew=await scope(A,c=>writeMaintenancePlan(c,A,van,'renewal',renewal));assert.equal(renew.dueOn,renewal.dueOn);
  const plans=await scope(A,c=>readMaintenancePlans(c,A,van));assert.equal(plans.schedules[0].version,2);assert.equal(plans.renewals[0].version,1);assert.equal(plans.dispatchAuthority,false);
  assert.equal(await scope(B,c=>readMaintenancePlans(c,B,van)),null);
  assert.equal(await scope(B,c=>writeMaintenancePlan(c,B,van,'schedule',plan)),null);
  assert.equal(await scope(A,c=>writeMaintenancePlan(c,A,tool,'schedule',plan)),null);
  await assert.rejects(scope(A,c=>c.query('DELETE FROM public.business_vehicle_schedules')),{code:'42501'});
  await assert.rejects(scope(A,c=>c.query('UPDATE public.business_vehicle_schedules SET asset_id=$1',[tool])),{code:'42501'});
  await assert.rejects(scope(A,c=>c.query('INSERT INTO public.business_vehicle_schedules(company_id,asset_id,service_type,interval_km,active) VALUES($1,$2,$3,10,true)',[A,tool,'guard_test'])),{code:'23514'});
  const audits=(await db.query("SELECT count(*)::integer AS n FROM audit_logs WHERE action='business.fleet.schedule.configure'")).rows[0].n;assert.equal(audits,2);
 }finally{await pool.end();await db.end();await scratch.drop();}
});
