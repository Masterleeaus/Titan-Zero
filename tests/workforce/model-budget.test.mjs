import test from "node:test";
import assert from "node:assert/strict";
import {createModelBudgetPort} from "../../server/workforce/runtime/model-budget.mjs";
const A="11111111-1111-4111-8111-111111111111", B="22222222-2222-4222-8222-222222222222";
const C="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", D="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const policy={model:"approved",inputMicrosPerMillion:1000000,outputMicrosPerMillion:2000000,maxRunTokens:100,maxRunMicros:100,pool:"assistant",period:"day",maxPeriodTokens:200,maxPeriodMicros:200};
const request={companyId:A,runId:"run",callId:C,attempt:1,model:"approved",maxInputTokens:30,maxOutputTokens:10};
function fixture(scope=A,overrides={},clock={day:'2026-12-14'},rows=new Map()) {
 const calls=[];
 const db={async query(sql,args){
  calls.push(sql);
  if(sql.startsWith("SELECT current_setting"))return {rows:[{company_id:scope,isolation:"read committed"}]};
  if(sql.startsWith("SELECT pg_advisory")){if(clock.onLock)clock.onLock();return {rows:[{}]};}
  if(sql.startsWith("SELECT to_char(clock_timestamp()"))return {rows:[{budget_day:clock.day}]};
  if(sql.startsWith("SELECT 1 FROM")){const previous=rows.get(JSON.stringify([...args.slice(0,3),1]));return {rows:previous?.outcome==="rate_limited"&&previous.model===args[3]&&previous.input===args[4]&&previous.output===args[5]&&previous.pool===args[6]&&(args.length===7?previous.funding==='legacy':previous.funding===args[7]&&previous.currency===args[8]&&previous.revision===args[9])?[{}]:[]};}
  if(sql.startsWith("SELECT COALESCE")&&sql.includes('AS managed_micros')){let rt=0n,rm=0n,ur=0n,mt=0n,ma=0n,mm=0n,unresolved=0n,uc=0n;for(const row of rows.values()){if(row.company!==args[0])continue;if(row.run===args[1]){rt+=row.tokens;if(row.currency===args[4])rm+=row.micros;else ur++;}if(row.day>=args[3]&&row.day<=args[2]){mt+=row.tokens;if(row.currency==='AUD')ma+=row.micros;else uc++;if(row.funding==='managed'&&row.currency==='AUD')mm+=row.micros;else if(row.funding==='legacy'||row.funding==='managed')unresolved++;}}return {rows:[{run_tokens:String(rt),run_micros:String(rm),unresolved_run:String(ur),month_tokens:String(mt),month_aud_micros:String(ma),managed_micros:String(mm),unresolved:String(unresolved),unresolved_company:String(uc)}]};}
  if(sql.startsWith("SELECT COALESCE")){let rt=0n,rm=0n,dt=0n,dm=0n;for(const row of rows.values()){if(row.company!==args[0])continue;if(row.pool===args[4]&&row.day>=args[3]&&row.day<=args[2]){dt+=row.tokens;dm+=row.micros;}if(row.run===args[1]){rt+=row.tokens;rm+=row.micros;}}return {rows:[{run_tokens:String(rt),run_micros:String(rm),period_tokens:String(dt),period_micros:String(dm)}]};}
  const key=JSON.stringify(args.slice(0,4));
  if(sql.startsWith("INSERT")){if(rows.has(key))return {rows:[]};rows.set(key,{company:args[0],run:args[1],model:args[4],input:args[5],output:args[6],tokens:BigInt(args[9]),micros:BigInt(args[10]),day:args[11],pool:args[12],funding:args[13]??'legacy',currency:args[14]??null,revision:args[15]??null,outcome:null});return {rows:[{call_id:args[2]}]};}
  if(sql.startsWith("UPDATE")){const row=rows.get(key);if(!row||row.outcome!==null)return {rows:[]};row.outcome=args[4];row.tokens=BigInt(args[7]);row.micros=BigInt(args[8]);return {rows:[{call_id:args[2]}]};}
  throw Error("unexpected SQL");
 }};
 const liveResolver=overrides.commercial ? {resolveCommercialUnderLock:async()=>overrides.commercial} : {};
 const port=createModelBudgetPort(A,fn=>fn(db),{...policy,...liveResolver,...overrides});
 return {port,rows,calls};
}
test("reserve before send, settle known usage and deny duplicate identity",async()=>{
 const {port,rows,calls}=fixture();const h=await port.reserve(request);assert.ok(h);assert.equal([...rows.values()][0].micros,50n);
 await h.settle({outcome:"success",usage:{inputTokens:10,outputTokens:2,totalTokens:12}});
 assert.equal([...rows.values()][0].micros,14n);assert.equal(await port.reserve(request),null);
 await assert.rejects(h.settle({outcome:"unavailable",usage:null}),/already settled/);
 assert.match(calls[1],/pg_advisory_xact_lock/);
});
test("unknown usage remains charged; retry requires prior rate limit",async()=>{
 const {port,rows}=fixture();assert.equal(await port.reserve({...request,attempt:2}),null);
 const h=await port.reserve(request);await h.settle({outcome:"rate_limited",usage:null});
 assert.equal([...rows.values()][0].micros,50n);
 assert.ok(await port.reserve({...request,attempt:2}));
 assert.equal(await port.reserve({...request,callId:D}),null);
});
test("scope, unknown prices, limits and invalid receipts fail closed",async()=>{
 const {port,calls}=fixture(A,{maxRunMicros:49});assert.equal(await port.reserve({...request,companyId:B}),null);assert.equal(await port.reserve({...request,model:"other"}),null);assert.equal(calls.length,0);assert.equal(await port.reserve(request),null);
 await assert.rejects(fixture(B).port.reserve(request),/tenant-pinned/);
 assert.throws(()=>fixture(A,{inputMicrosPerMillion:0}),/configuration/);
 const f=fixture();const h=await f.port.reserve(request);
 await assert.rejects(h.settle({outcome:"success",usage:null}),/successful usage/);
 assert.equal([...f.rows.values()][0].outcome,null);
});
test("actual usage overrun is charged, not silently capped",async()=>{
 const {port,rows}=fixture();const h=await port.reserve(request);
 await h.settle({outcome:"usage_exceeded",usage:{inputTokens:80,outputTokens:20,totalTokens:100}});
 assert.equal([...rows.values()][0].micros,120n);
 assert.equal(await port.reserve({...request,callId:D}),null);
});

test("UTC bucket is sampled once after lock and used for both cap and insertion",async()=>{
 const clock={day:"2026-12-14"};
 const {port,rows,calls}=fixture(A,{maxPeriodMicros:50},clock);
 assert.ok(await port.reserve(request));
 assert.equal([...rows.values()][0].day,"2026-12-14");
 clock.onLock=()=>{clock.day="2026-12-15";};
 assert.ok(await port.reserve({...request,runId:"next-day",callId:D}));
 assert.equal([...rows.values()][1].day,"2026-12-15");
 assert.equal(await port.reserve({...request,runId:"third-run",callId:"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"}),null);
 assert.equal(calls.filter(sql=>sql.includes("clock_timestamp()")).length,3);
 for(let i=0;i<calls.length;i++)if(calls[i].includes("clock_timestamp()"))assert.match(calls[i-1],/pg_advisory_xact_lock/);
 clock.onLock=undefined;clock.day="2026-02-30";
 await assert.rejects(port.reserve({...request,runId:"invalid-clock"}),/invalid UTC budget day/);
 assert.equal(rows.size,2);
});

test("each allowance has its own cap and a monthly window resets on the first of the UTC month",async()=>{
 const rows=new Map(), clock={day:"2026-12-30"};
 const month={period:"month",maxPeriodTokens:1000,maxPeriodMicros:60};
 const assistant=fixture(A,{...month,pool:"assistant"},clock,rows).port, team=fixture(A,{...month,pool:"team"},clock,rows).port;
 assert.ok(await assistant.reserve(request));
 // The Assistant has 10 of 60 micros left; the Agent Teams allowance is untouched.
 assert.equal(await assistant.reserve({...request,runId:"a2",callId:D}),null);
 assert.ok(await team.reserve({...request,runId:"t1",callId:D}));
 assert.deepEqual([...rows.values()].map(r=>r.pool),["assistant","team"]);
 // Later in the same month still counts; the next UTC month starts again.
 clock.day="2026-12-31";
 assert.equal(await assistant.reserve({...request,runId:"a3",callId:"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"}),null);
 clock.day="2027-01-01";
 assert.ok(await assistant.reserve({...request,runId:"a4",callId:"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"}));
 assert.equal([...rows.values()].at(-1).day,"2027-01-01");
 // A retry may only reuse a rate-limited first attempt from the same allowance.
 const h=await team.reserve({...request,runId:"t-retry",callId:"ffffffff-ffff-4fff-8fff-ffffffffffff"});
 await h.settle({outcome:"rate_limited",usage:null});
 assert.equal(await assistant.reserve({...request,runId:"t-retry",callId:"ffffffff-ffff-4fff-8fff-ffffffffffff",attempt:2}),null);
});
test("an unknown allowance or window is refused at construction",()=>{
 assert.throws(()=>fixture(A,{pool:"free"}),/configuration/);
 assert.throws(()=>fixture(A,{pool:undefined}),/configuration/);
 assert.throws(()=>fixture(A,{period:"week"}),/configuration/);
 assert.throws(()=>fixture(A,{maxPeriodMicros:0}),/configuration/);
});

// Monetary values are test fixtures, not product defaults.
const commercial = (funding,tier='agent_team',priceCurrency='AUD',caps={companyMonthlyTokens:120,companyMonthlyAudMicros:100000000}) => ({funding,tier,priceCurrency,priceRevision:'price-v1',...caps,...(funding==='managed'?{managedMonthlyAudMicros:tier==='assistant'?20000000:50000000}:{})});
const large = {inputMicrosPerMillion:500000000000,outputMicrosPerMillion:500000000000,maxRunTokens:100,maxRunMicros:100000000};
const next=n=>({...request,runId:'run-'+n,callId:'cccccccc-cccc-4ccc-8ccc-'+String(n).padStart(12,'0')});
test("company monthly tokens span funding modes and pools; rollover restores room",async()=>{
 const rows=new Map(),clock={day:'2026-12-14'};
 const mk=(pool,funding='managed')=>fixture(A,{...large,pool,commercial:commercial(funding)},clock,rows).port;
 assert.ok(await mk('assistant').reserve(next(1)));
 assert.ok(await mk('team').reserve(next(2)));
 assert.equal(await mk('smart_task').reserve(next(3)),null);
 assert.ok(await mk('team','byok').reserve(next(4)));
 assert.equal(await mk('assistant','byok').reserve(next(5)),null);
 clock.day='2027-01-01';
 assert.ok(await mk('assistant').reserve(next(6)));
});
test("owner cost and token caps apply independently; no funding switch or currency bypass",async()=>{
 const rows=new Map(),clock={day:'2026-12-14'};
 const mk=(funding,caps)=>fixture(A,{...large,commercial:commercial(funding,'agent_team','AUD',caps)},clock,rows).port;
 const caps={companyMonthlyTokens:1000,companyMonthlyAudMicros:40000000};
 assert.ok(await mk('managed',caps).reserve(next(1)));
 assert.ok(await mk('byok',caps).reserve(next(2)));
 assert.equal(await mk('byok',caps).reserve(next(3)),null);
 const tokenPort=fixture(A,{...large,commercial:commercial('byok','agent_team','AUD',{companyMonthlyTokens:40,companyMonthlyAudMicros:100000000})},clock,new Map()).port;
 assert.ok(await tokenPort.reserve(next(4)));
 assert.equal(await tokenPort.reserve(next(5)),null);
 const foreignRows=new Map();
 // Simulate a historical non-AUD row, not a newly admitted commercial request.
 foreignRows.set('historic',{company:A,run:'historical',tokens:40n,micros:20000000n,day:clock.day,pool:'assistant',funding:'byok',currency:'USD'});
 assert.equal(await fixture(A,{...large,commercial:commercial('byok','agent_team','AUD',caps)},clock,foreignRows).port.reserve(next(7)),null);
});
test("missing or invalid caps, absent managed ceiling and unknown legacy costs fail closed",async()=>{
 for(const funding of ['managed','byok']){
  assert.throws(()=>fixture(A,{commercial:commercial(funding,'agent_team','AUD',{})}),/configuration/);
  assert.throws(()=>fixture(A,{commercial:commercial(funding,'agent_team','AUD',{companyMonthlyTokens:0})}),/configuration/);
 }
 assert.throws(()=>fixture(A,{commercial:{...commercial('managed'),managedMonthlyAudMicros:undefined}}),/configuration/);
 assert.throws(()=>fixture(A,{pool:'team',commercial:commercial('managed','assistant')}),/configuration/);
 assert.throws(()=>fixture(A,{commercial:commercial('managed','agent_team','USD')}),/configuration/);
 assert.throws(()=>fixture(A,{commercial:commercial('byok','agent_team','USD',{companyMonthlyAudMicros:1})}),/configuration/);
 assert.throws(()=>fixture(A,{...large,maxRunMicros:undefined,commercial:commercial('byok')}),/configuration/);
 assert.throws(()=>fixture(A,{...large,maxRunMicros:0,commercial:commercial('byok')}),/configuration/);
 const rows=new Map(),clock={day:'2026-12-14'};
 assert.ok(await fixture(A,{},clock,rows).port.reserve(request));
 assert.equal(await fixture(A,{...large,commercial:commercial('managed')},clock,rows).port.reserve(next(8)),null);
 assert.equal(await fixture(A,{...large,commercial:commercial('byok','agent_team','AUD',{companyMonthlyAudMicros:100000000})},clock,rows).port.reserve(next(9)),null);
 assert.equal(await fixture(A,{...large,commercial:commercial('byok')},clock,rows).port.reserve(next(10)),null);
});
test("commercial run cost is shared across funding modes and unresolved currency fails closed",async()=>{
 const clock={day:'2026-12-14'},rows=new Map(),runId='shared-commercial-run';
 const mk=(funding,currency='AUD',caps={companyMonthlyTokens:1000,companyMonthlyAudMicros:100000000})=>
  fixture(A,{...large,maxRunMicros:30000000,commercial:commercial(funding,'agent_team',currency,caps)},clock,rows).port;
 assert.ok(await mk('managed').reserve({...next(21),runId}));
 assert.equal(await mk('byok').reserve({...next(22),runId}),null);
 const foreignRows=new Map(),foreignRun='mixed-currency-run';
 foreignRows.set('historic',{company:A,run:foreignRun,tokens:40n,micros:20000000n,day:clock.day,pool:'assistant',funding:'byok',currency:'USD'});
 const aud=fixture(A,{...large,maxRunMicros:30000000,commercial:commercial('byok','agent_team','AUD')},clock,foreignRows).port;
 assert.equal(await aud.reserve({...next(24),runId:foreignRun}),null);
});

test("commercial admission requires a live resolver, rechecks caps after the lock and refuses changed identity",async()=>{
 const initial=commercial('byok','agent_team','AUD',{companyMonthlyTokens:120,companyMonthlyAudMicros:100000000});
 assert.throws(()=>fixture(A,{commercial:initial,resolveCommercialUnderLock:undefined}),/configuration/);
 let live=initial, locked=false, calls=0;
 const clock={day:'2026-12-14',onLock:()=>{locked=true;}};
 const f=fixture(A,{commercial:initial,resolveCommercialUnderLock:async(db,co)=>{
   assert.equal(co,A);assert.equal(locked,true);calls++;return live;
 }},clock);
 assert.ok(await f.port.reserve(next(11)));
 // A request waits for a cap reduction that leaves no room.
 locked=false;clock.onLock=()=>{locked=true;live={...initial,companyMonthlyTokens:40};};
 assert.equal(await f.port.reserve(next(12)),null);
 assert.equal(f.rows.size,1);
 clock.onLock=()=>{locked=true;};
 for(const changed of [null,{...initial,companyMonthlyAudMicros:undefined},{...initial,funding:'managed',managedMonthlyAudMicros:1000},{...initial,tier:'assistant'},{...initial,priceRevision:'new-price'},{...initial,priceCurrency:'USD'}]){
   live=changed;assert.equal(await f.port.reserve(next(13)),null);
 }
 live=initial;assert.ok(await f.port.reserve(next(14)));
 assert.equal(calls,9);assert.equal(f.rows.size,2);
 const failed=fixture(A,{commercial:initial,resolveCommercialUnderLock:async()=>{throw Error('policy unavailable');}});
 assert.equal(await failed.port.reserve(next(15)),null);assert.equal(failed.rows.size,0);
});

test('commercial AUD cap denial at construction and current locked reserve',async()=>{
 for(const funding of ['managed','byok']){
  for(const cap of [undefined,null,0,-1,0.5,Number.MAX_SAFE_INTEGER+1]){
   const commercialPolicy=commercial(funding,'agent_team','AUD',{companyMonthlyTokens:120,companyMonthlyAudMicros:cap});
   assert.throws(()=>fixture(A,{commercial:commercialPolicy}),/configuration/);
   const f=fixture(A,{commercial:commercial(funding),resolveCommercialUnderLock:async()=>commercialPolicy});
   assert.equal(await f.port.reserve(request),null);assert.equal(f.rows.size,0);assert.ok(!f.calls.some(sql=>sql.startsWith('INSERT')));
  }
 }
});

test('commercial AUD cap denial on company aggregate and unresolved historical currency',async()=>{
 const clock={day:'2026-12-14'},caps={companyMonthlyTokens:1000,companyMonthlyAudMicros:100};
 for(const funding of ['managed','byok']) for(const historical of [{currency:'AUD',micros:60n},{currency:'USD',micros:1n},{currency:null,micros:1n}]){
  const rows=new Map([['historical',{company:A,run:'prior-run',tokens:10n,day:clock.day,pool:'team',funding:'byok',...historical}]]);
  const f=fixture(A,{commercial:commercial(funding,'agent_team','AUD',caps)},clock,rows);
  assert.equal(await f.port.reserve(request),null);assert.equal(f.rows.size,1);
  assert.ok(!f.calls.some(sql=>sql.startsWith('INSERT')));
 }
});
