import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {withTenant} from '../../server/infrastructure/database/tenant-context.ts';
import {createScratchDatabase,enabled,ensureRestrictedRole,readMigration} from './support/tenancy-migration-chain.mjs';
import {registerAsset,changeAssetCondition,listAssets} from '../../server/modules/business/asset-register.mjs';
import {recordFuel,recordService,readFleetOverview} from '../../server/modules/business/fleet-store.mjs';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
// #1153/#1154: the promoted 0082 migration, restricted desk_app writes, canonical audit receipts and tenant isolation.
test('0082 asset register and fleet logs: restricted writes, audit allowlist, vehicle guard and tenant isolation',{skip:enabled?false:'requires disposable PostgreSQL'},async()=>{
 const scratch=await createScratchDatabase(),db=new pg.Client({connectionString:scratch.url}),pool=new pg.Pool({connectionString:scratch.url,max:4});
 await db.connect();
 try{
  await ensureRestrictedRole(db);
  await db.query("CREATE TABLE companies(id uuid PRIMARY KEY,name text NOT NULL)");
  await db.query("CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false)");
  await db.query("CREATE TABLE user_company_memberships(user_id varchar NOT NULL REFERENCES users(id),company_id uuid NOT NULL,role text NOT NULL,PRIMARY KEY(user_id,company_id))");
  await db.query("CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,company_id uuid NOT NULL,user_id varchar REFERENCES users(id),action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text)");
  await db.query(readMigration('0050_business_api_authority'));
  await db.query(readMigration('0082_business_assets_fleet'));
  await db.query(readMigration('0082_business_assets_fleet'));
  await db.query('GRANT USAGE ON SCHEMA public TO desk_app');
  await db.query("INSERT INTO companies VALUES($1,'A'),($2,'B')",[A,B]);
  await db.query("INSERT INTO users(id) VALUES('owner'),('staff'),('outsider')");
  await db.query("INSERT INTO user_company_memberships VALUES('owner',$1,'owner'),('staff',$1,'member'),('outsider',$2,'owner')",[A,B]);
  const scope=(co,fn)=>withTenant(pool,co,fn,{appRole:'desk_app'});
  const van=randomUUID(),drill=randomUUID();
  const created=await scope(A,c=>registerAsset(c,A,van,{assetType:'vehicle',name:'Van 1',serialNumber:'VAN-001',conditionState:'good'}));
  assert.equal(created.id,van);
  assert.equal(created.version,1);
  await scope(A,c=>registerAsset(c,A,drill,{assetType:'equipment',name:'Carpet extractor',serialNumber:null,conditionState:'unknown'}));
  await scope(A,c=>c.query('SELECT public.business_append_audit($1,$2,$3,$4)',[A,'owner','business.asset.register',van]));
  await assert.rejects(scope(A,c=>c.query('SELECT public.business_append_audit($1,$2,$3,$4)',[A,'staff','business.asset.register',van])),{code:'42501'});
  await assert.rejects(scope(A,c=>c.query('SELECT public.business_append_audit($1,$2,$3,$4)',[A,'owner','business.asset.unknown',van])),{code:'23514'});
  const changed=await scope(A,c=>changeAssetCondition(c,A,van,1,'fair'));
  assert.equal(changed.version,2);
  assert.equal(await scope(A,c=>changeAssetCondition(c,A,van,1,'poor')),null);
  const fuelId=randomUUID();
  const fuel=await scope(A,c=>recordFuel(c,A,van,fuelId,{filledAt:new Date(Date.now()-3600000).toISOString(),odometerKm:1200,fuelMl:45000,isFullTank:true,odometerSuspect:false}));
  assert.ok(fuel);
  await scope(A,c=>c.query('SELECT public.business_append_audit($1,$2,$3,$4)',[A,'owner','business.fleet.fuel.record',fuelId]));
  const svc=await scope(A,c=>recordService(c,A,van,randomUUID(),{servicedOn:new Date().toISOString().slice(0,10),serviceType:'oil_change',odometerKm:1200,odometerSuspect:false}));
  assert.ok(svc);
  assert.equal(await scope(A,c=>recordFuel(c,A,drill,randomUUID(),{filledAt:new Date().toISOString(),odometerKm:null,fuelMl:1000,isFullTank:false,odometerSuspect:false})),null);
  await assert.rejects(scope(A,c=>c.query("INSERT INTO public.business_vehicle_fuel(company_id,asset_id,id,filled_at,fuel_ml,full_tank,odometer_suspect) VALUES($1,$2,$3,now(),10,false,false)",[A,drill,randomUUID()])),{code:'23514'});
  await assert.rejects(scope(A,c=>c.query('DELETE FROM public.business_vehicle_fuel')),{code:'42501'});
  assert.ok(await scope(A,c=>readFleetOverview(c,A,van,new Date().toISOString().slice(0,10))));
  // Verified service evidence agrees at first, then a second non-suspect
  // service reading on the same day invalidates the distance baseline.
  const serviceDay=svc.servicedOn;
  await db.query("INSERT INTO public.business_vehicle_schedules(company_id,asset_id,service_type,interval_km,active) VALUES($1,$2,'oil_change',10000,true)",[A,van]);
  const known=await scope(A,c=>readFleetOverview(c,A,van,serviceDay));
  assert.equal(known.serviceDues[0].dueOdometerKm,11200);
  assert.ok(await scope(A,c=>recordService(c,A,van,randomUUID(),{servicedOn:serviceDay,serviceType:'oil_change',odometerKm:1300,odometerSuspect:false})));
  const conflicted=await scope(A,c=>readFleetOverview(c,A,van,serviceDay));
  assert.equal(conflicted.currentOdometerKm,null);
  assert.equal(conflicted.serviceDues[0].dueOdometerKm,null);
  assert.equal(conflicted.serviceDues[0].status,'unknown');
  for(const table of ['business_assets','business_vehicle_fuel','business_vehicle_service'])assert.equal((await scope(B,c=>c.query('SELECT * FROM public.'+table))).rows.length,0);
  assert.equal((await scope(B,c=>listAssets(c,B,{}))).length,0);
  await assert.rejects(scope(B,c=>c.query("INSERT INTO public.business_assets(company_id,id,asset_type,name,condition_state,lifecycle_state) VALUES($1,$2,'tool','x','unknown','registered')",[A,randomUUID()])),{code:'42501'});
  const audit=(await db.query("SELECT action,resource_type FROM audit_logs ORDER BY action")).rows;
  assert.deepEqual(audit.map(r=>r.action+':'+r.resource_type),['business.asset.register:business_asset','business.fleet.fuel.record:business_vehicle_fuel']);
  await assert.rejects(db.query(readMigration('0082_business_assets_fleet','down')),/0082 down refused, nothing was dropped/);
 }finally{await pool.end();await db.end();await scratch.drop();}
});
