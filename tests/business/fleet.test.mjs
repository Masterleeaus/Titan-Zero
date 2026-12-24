import test from 'node:test';
import assert from 'node:assert/strict';
import { fuelSegments,summariseFuel,serviceDue,renewalDue,isoDay } from '../../server/modules/business/fleet-metrics.mjs';
import { validateFuel,recordFuel,recordService,readFleetOverview } from '../../server/modules/business/fleet-store.mjs';
import { isUnchangedBusinessRow } from '../../server/modules/business/business-mutation-result.mjs';
const C='11111111-1111-4111-8111-111111111111',A='22222222-2222-4222-8222-222222222222',I='33333333-3333-4333-8333-333333333333';
const fill=(day,odometerKm,fuelMl,isFullTank=true,odometerSuspect=false)=>({filledAt:'2026-01-'+day+'T10:00:00Z',odometerKm,fuelMl,isFullTank,odometerSuspect});
test('full tank deltas include partial litres, not initial full tank',()=>{
 const rows=[fill('01',1000,50000),fill('05',1200,10000,false),fill('10',1500,30000)];
 const s=summariseFuel(rows);assert.equal(s.segments.length,1);assert.equal(s.latest.distanceKm,500);assert.equal(s.latest.fuelMl,40000);assert.equal(s.latest.kmPerLitre,12.5);assert.equal(s.latest.litresPer100Km,8);
});
test('rolling fuel economy is weighted by distance and fuel, not average ratios',()=>{
 const s=summariseFuel([fill('01',1000,50000),fill('05',1200,20000),fill('10',1600,20000)]);
 assert.equal(s.rolling.kmPerLitre,15);assert.equal(s.rolling.litresPer100Km,6.7);
});
test('suspect, duplicate timestamps and odometer regressions invalidate segments',()=>{
 for(const bad of [fill('05',1200,10000,false,true),fill('01',1200,10000,false),fill('05',900,10000,false),fill('05',null,10000,false)]){
  assert.equal(fuelSegments([fill('01',1000,50000),bad,fill('10',1500,30000)]).length,0);
 }
});
test('no full-tank pair remains unknown; invalid fuel values and timestamps rejected',()=>{
 assert.equal(summariseFuel([fill('01',1000,10000)]).latest,null);
 for(const patch of [{fuelMl:0},{odometerKm:-1},{odometerSuspect:'false'},{filledAt:'2026-02-30T00:00:00Z'},{companyId:C}])assert.throws(()=>validateFuel({...fill('01',1000,10000),...patch}));
 assert.throws(()=>isoDay('2026-02-30'));
});
const schedule={serviceType:'oil_change',intervalKm:10000,intervalMonths:1,isActive:true};
const service={serviceType:'oil_change',servicedOn:'2026-01-31',odometerKm:80000,odometerSuspect:false};
test('maintenance uses stricter calendar/distance axis and clamps month end',()=>{
 const result=serviceDue({schedule,records:[service],currentOdometerKm:91000,today:'2026-02-01'});
 assert.equal(result.dueDate,'2026-02-28');assert.equal(result.kmRemaining,-1000);assert.equal(result.status,'overdue');
});
test('missing, future, suspect or incomplete evidence cannot report healthy',()=>{
 const base={schedule,records:[],currentOdometerKm:80000,today:'2026-02-01'};
 assert.equal(serviceDue(base).status,'unknown');
 assert.equal(serviceDue({...base,records:[{...service,servicedOn:'2026-03-01'}]}).status,'unknown');
 assert.equal(serviceDue({...base,records:[{...service,odometerSuspect:true}]}).status,'unknown');
 assert.equal(serviceDue({...base,records:[service],currentOdometerKm:null}).status,'unknown');
 assert.equal(serviceDue({...base,schedule:{...schedule,isActive:false}}).status,'inactive');
});
test('registration renewal status honours actual days and inactivity',()=>{
 assert.equal(renewalDue({renewal:{dueOn:'2026-02-01',isActive:true},today:'2026-02-02'}).status,'overdue');
 assert.equal(renewalDue({renewal:{dueOn:'2026-02-01',isActive:false},today:'2026-02-02'}).status,'inactive');
});
const car={id:A,companyId:C,lifecycleState:'registered'};
test('fuel capture locks canonical vehicle and binds company asset and identity',async()=>{
 const calls=[];const client={query:async(sql,args)=>{calls.push({sql,args});return {rows:calls.length===1?[car]:calls.length===2?[]:[{id:I}]};}};
 await recordFuel(client,C,A,I,fill('01',1000,10000));
 assert.match(calls[0].sql,/asset_type='vehicle' FOR UPDATE/);
 assert.deepEqual(calls[2].args,[C,A,I,'2026-01-01T10:00:00.000Z',1000,10000,true,false]);
});
test('fuel replay no-op and changed payload conflict; missing vehicle cannot write',async()=>{
 const row={...validateFuel(fill('01',1000,10000)),id:I};
 for(const [rows,expected] of [[[car,row],true],[[car,{...row,fuelMl:1}],false],[[],false]]){
  let calls=0;const client={query:async()=>({rows:rows[calls]?[rows[calls++]]:(calls++,[])})};
  const result=await recordFuel(client,C,A,I,fill('01',1000,10000));
  if(expected)assert.equal(isUnchangedBusinessRow(result),true);else assert.equal(result,null);
  assert.equal(calls,rows.length||1);
 }
});
test('service capture uses scoped immutable record and rejects retired vehicle',async()=>{
 const calls=[];const client={query:async(sql,args)=>{calls.push({sql,args});return {rows:calls.length===1?[{...car,lifecycleState:'retired'}]:[]};}};
 assert.equal(await recordService(client,C,A,I,service),null);assert.equal(calls.length,2);
});
test('overview queries tenant and asset; no independent dispatch authority',async()=>{
 const calls=[];const client={query:async(sql,args)=>{calls.push({sql,args});return {rows:calls.length===1?[car]:[]};}};
 const result=await readFleetOverview(client,C,A,'2026-02-01');
 assert.equal(result.dispatchAuthority,false);assert.equal(result.currentOdometerKm,null);assert.equal(result.fuel.latest,null);assert.equal(calls.length,5);
 for(const call of calls)assert.deepEqual(call.args.slice(0,2),[C,A]);
});


test('maintenance retains calendar evidence but never selects a disputed distance baseline',()=>{
 const base={schedule,records:[service,{...service,odometerKm:81000}],currentOdometerKm:82000,today:'2026-02-01'};
 const result=serviceDue(base);
 assert.equal(result.dueOdometerKm,null);assert.equal(result.kmRemaining,null);assert.equal(result.dueDate,'2026-02-28');assert.equal(result.status,'unknown');
 const distanceOnly={...base,schedule:{...schedule,intervalMonths:null}};
 assert.equal(serviceDue(distanceOnly).status,'unknown');
 for(const extra of [{...service},{...service,odometerKm:null},{...service,odometerKm:81000,odometerSuspect:true},{...service,servicedOn:'2026-01-30',odometerKm:79000}]){
  assert.equal(serviceDue({...distanceOnly,records:[service,extra]}).dueOdometerKm,90000);
 }
 assert.equal(serviceDue({...distanceOnly,records:[{...service,odometerKm:null,odometerConflict:true},service]}).dueOdometerKm,null);
});
test('fleet overview propagates a grouped latest-service-day conflict without inventing current distance',async()=>{
 for(const [filledAt,expected] of [['2026-01-31T10:00:00.000Z',null],['2026-02-01T10:00:00.000Z',82000]]){
  const calls=[];
  const client={query:async(sql,args)=>{
   calls.push({sql,args});
   if(sql.includes('FROM public.business_assets'))return {rows:[car]};
   if(sql.includes('FROM public.business_vehicle_fuel'))return {rows:[{...fill('31',82000,10000),filledAt}]};
   if(sql.includes('FROM public.business_vehicle_schedules'))return {rows:[{...schedule,intervalMonths:null}]};
   if(sql.includes('FROM public.business_vehicle_service'))return {rows:sql.includes('count(DISTINCT odometer_km)>1')?[{...service,odometerKm:null,odometerConflict:true}]:[{...service,odometerKm:81000}]};
   return {rows:[]};
  }};
  const result=await readFleetOverview(client,C,A,'2026-02-01');
  assert.equal(result.currentOdometerKm,expected);assert.equal(result.serviceDues[0].dueOdometerKm,null);assert.equal(result.serviceDues[0].status,'unknown');assert.equal(result.dispatchAuthority,false);
  assert.match(calls[3].sql,/GROUP BY service_type,serviced_on/);
  assert.deepEqual(calls[3].args,[C,A,'2026-02-01']);
 }
});
