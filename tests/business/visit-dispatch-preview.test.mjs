import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readVisitDispatchPreview} from '../../server/modules/business/visit-dispatch-preview.mjs';
import {businessHandler} from '../../server/modules/business/business-http.mjs';
const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';
const J='33333333-3333-4333-8333-333333333333', V='44444444-4444-4444-8444-444444444444';
const U='55555555-5555-4555-8555-555555555555', W='66666666-6666-4666-8666-666666666666';
const input={jobId:J,visitId:V};
const staff=(id,overlap,extra={})=>({id,name:'Staff',companyId:A,role:'member',overlap,hours:null,onLeave:false,bookingConflict:false,holdConflict:false,previousVisit:null,nextVisit:null,...extra});
const snapshot=(rows=[staff(U,true),staff(W,false)])=>({companyId:A,jobId:J,visitId:V,scheduledStart:new Date('2027-01-01T00:00:00Z'),scheduledEnd:new Date('2027-01-01T01:00:00Z'),rows});
function db(rows){return {calls:[],async query(sql,args){this.calls.push({sql,args});return {rows};}};}
test('one scoped read distinguishes conflict from absence of observed overlap, not availability',async()=>{
 const c=db([snapshot()]), result=await readVisitDispatchPreview(c,A,U,input);
 assert.deepEqual(result.rows.map(r=>r.conflict),['overlapping_active_visit','no_visit_overlap_observed']);
 assert.equal(result.proposalOnly,true);assert.equal(result.grantsAuthority,false);
 assert.equal(result.checkedScope,'active_visits_staff_hours_time_off_confirmed_bookings_and_live_staffed_holds');
 assert.equal(result.requestedMinutes,60);
 assert.deepEqual(result.rows.map(r=>r.availability),['blocked','review_required']);assert.equal(c.calls.length,1);
 assert.deepEqual(c.calls[0].args,[A,U,J,V,'',100,0]);
 assert.match(c.calls[0].sql,/other.company_id=v.company_id/);
 assert.match(c.calls[0].sql,/other.id<>v.id/);
 assert.match(c.calls[0].sql,/other.status IN \('scheduled','arrived','in_progress'\)/);
 assert.match(c.calls[0].sql,/other.scheduled_start<v.scheduled_end AND other.scheduled_end>v.scheduled_start/);
 assert.match(c.calls[0].sql,/business_list_staff/);
 assert.match(c.calls[0].sql,/absence.company_id=v.company_id AND absence.staff_user_id=s.id/);
 assert.match(c.calls[0].sql,/absence.starts_at<v.scheduled_end AND absence.ends_at>v.scheduled_start/);
 assert.match(c.calls[0].sql,/h.company_id=v.company_id AND h.staff_user_id=s.id/);
 assert.doesNotMatch(c.calls[0].sql,/\b(?:INSERT|UPDATE|DELETE)\b/i);
 assert.doesNotMatch(JSON.stringify(result),/otherVisit|travelMinutes|capacityMinutes/);
});
test('missing, terminal or foreign target cannot produce a preview',async()=>{
 const c=db([]);assert.equal(await readVisitDispatchPreview(c,A,U,input),null);
 assert.match(c.calls[0].sql,/v.company_id=\$1 AND v.work_order_id=\$3 AND v.id=\$4/);
 assert.match(c.calls[0].sql,/v.status='scheduled' AND j.status NOT IN \('completed','cancelled'\)/);
 await assert.rejects(readVisitDispatchPreview(db([{...snapshot(),companyId:B}]),A,U,input),/Invalid dispatch snapshot/);
});
test('malformed, duplicate and foreign staff evidence fails closed',async()=>{
 for(const rows of [[{...staff(U,true),companyId:B}],[staff(U,false),staff(U,true)],[staff(U,null)],[{...staff(U,false),role:'guest'}]]) {
  await assert.rejects(readVisitDispatchPreview(db([snapshot(rows)]),A,U,input),/Invalid dispatch candidate/);
 }
 await assert.rejects(readVisitDispatchPreview(db([snapshot()]),A,U,{...input,limit:1}),/Invalid dispatch snapshot/);
});
test('bounded request, explicit empty page and invalid input rejected before SQL',async()=>{
 const c=db([snapshot([])]);assert.deepEqual((await readVisitDispatchPreview(c,A,U,{...input,search:' clean ',limit:1,offset:100})).rows,[]);
 assert.deepEqual(c.calls[0].args,[A,U,J,V,'clean',1,100]);
 const bad=db([]);for(const extra of [{visitId:'bad'},{limit:101},{offset:-1},{search:'x'.repeat(101)}]) await assert.rejects(readVisitDispatchPreview(bad,A,U,{...input,...extra}),TypeError);
 assert.equal(bad.calls.length,0);
});
test('existing business HTTP authority refuses members before preview and does not audit reads',async()=>{
 for(const role of ['member','owner']){
  const calls=[];const client={async query(sql,args){calls.push(sql);return {rows:sql.includes('business_actor_role')?[{role}]:[snapshot()]};}};
  // businessHandler's run order is client, company, input, actor.
  const mounted=businessHandler({transact:async(company,work)=>{assert.equal(company,A);return work(client);},parse:()=>input,run:(c,co,i,actor)=>readVisitDispatchPreview(c,co,actor,i)});
  const out={status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
  await mounted({user:{id:U,companyId:A}},out);
  assert.equal(out.code,role==='owner'?200:403);assert.equal(calls.length,role==='owner'?2:1);
  assert.ok(calls.every(sql=>!sql.includes('business_append_audit')));
 }
});
test('native route registers authenticated preview in the server',()=>{
 const route=readFileSync(new URL('../../server/routes/core/visit-dispatch-routes.ts',import.meta.url),'utf8');
 const root=readFileSync(new URL('../../server/routes.ts',import.meta.url),'utf8');
 assert.match(route,/authenticateToken as RequestHandler,handler as RequestHandler/);
 assert.match(route,/businessHandler\(/);assert.match(route,/withTenant\(pool,companyId,work\)/);
 assert.match(root,/registerVisitDispatchRoutes\(app\)/);
});

test('configured local hours and leave use canonical timezone math; no nominal fallback',async()=>{
 const hours={timezone:'Australia/Melbourne',availability:{friday:{enabled:true,start:'10:00',end:'13:00'}}};
 const outside={timezone:'Australia/Melbourne',availability:{friday:{enabled:true,start:'13:00',end:'17:00'}}};
 const invalid={timezone:'Not/AZone',availability:{}};
 for(const [extra,coverage,state,reasons] of [
  [{hours},'within_configured_hours','within_recorded_hours_no_observed_conflict',[]],
  [{hours,onLeave:true},'within_configured_hours','blocked',['recorded_time_off']],
  [{hours:outside},'outside_configured_hours','blocked',['outside_configured_hours']],
  [{hours:invalid},'unknown','review_required',['working_hours_unknown']],
  [{hours:null,onLeave:true},'unknown','blocked',['recorded_time_off','working_hours_unknown']],
  [{hours:{timezone:'Australia/Melbourne',availability:{}}},'outside_configured_hours','blocked',['outside_configured_hours']]
 ]){
  const data=await readVisitDispatchPreview(db([snapshot([staff(U,false,extra)])]),A,U,input);
  assert.equal(data.rows[0].hoursCoverage,coverage);
  assert.equal(data.rows[0].availability,state);
  assert.deepEqual(data.rows[0].reasons,reasons);
  assert.equal(data.rows[0].timeOffConflict,extra.onLeave===true);
  assert.equal(data.grantsAuthority,false);
  assert.equal(Object.hasOwn(data.rows[0],'hours'),false);
 }
 const long={...snapshot([staff(U,false,{hours})]),scheduledEnd:new Date('2027-03-01T00:00:00Z')};
 assert.equal((await readVisitDispatchPreview(db([long]),A,U,input)).rows[0].hoursCoverage,'unknown');
});

test('confirmed booking and live hold conflicts block independently of known hours',async()=>{
 for(const [extra,expected] of [
   [{bookingConflict:true},['confirmed_booking_conflict','working_hours_unknown']],
   [{holdConflict:true},['active_booking_hold_conflict','working_hours_unknown']],
   [{bookingConflict:true,holdConflict:true},['confirmed_booking_conflict','active_booking_hold_conflict','working_hours_unknown']]
 ]){
   const c=db([snapshot([staff(U,false,extra)])]), result=await readVisitDispatchPreview(c,A,U,input);
   assert.equal(result.rows[0].availability,'blocked');
   assert.deepEqual(result.rows[0].reasons,expected);
   assert.equal(result.rows[0].bookingConflict,extra.bookingConflict===true);
   assert.equal(result.rows[0].holdConflict,extra.holdConflict===true);
   assert.match(c.calls[0].sql,/b.company_id=v.company_id AND b.staff_user_id=s.id/);
   assert.match(c.calls[0].sql,/b.status='confirmed'/);
   assert.match(c.calls[0].sql,/b.blocked_range/);
   assert.match(c.calls[0].sql,/q.company_id=b.company_id AND q.booking_id=b.id AND q.status='approved'/);
   assert.match(c.calls[0].sql,/linked.assigned_user_id=s.id::uuid/);
   assert.match(c.calls[0].sql,/linked.scheduled_start=b.starts_at AND linked.scheduled_end=b.ends_at/);
   assert.match(c.calls[0].sql,/linked.id=v.id OR/);
   assert.match(c.calls[0].sql,/hold.company_id=v.company_id AND hold.staff_user_id=s.id/);
   assert.match(c.calls[0].sql,/hold.released_at IS NULL AND hold.expires_at>statement_timestamp\(\)/);
   assert.match(c.calls[0].sql,/cal.company_id=hold.company_id/);
   assert.equal(result.grantsAuthority,false);
 }
 for(const extra of [{bookingConflict:null},{holdConflict:undefined}]){
   await assert.rejects(readVisitDispatchPreview(db([snapshot([staff(U,false,extra)])]),A,U,input),/Invalid dispatch candidate/);
 }
});

test('adjacent field visits expose actual schedule gap, never guessed travel duration',async()=>{
 const hours={timezone:'Australia/Melbourne',availability:{friday:{enabled:true,start:'10:00',end:'13:00'}}};
 const previousVisit={gapMinutes:15,siteRelation:'different_recorded_property'};
 const nextVisit={gapMinutes:0,siteRelation:'property_unknown'};
 const c=db([snapshot([staff(U,false,{hours,previousVisit,nextVisit})])]);
 const data=await readVisitDispatchPreview(c,A,U,input);
 assert.equal(data.travelHorizonMinutes,1440);
 assert.equal(data.travelDurationsVerified,false);
 assert.equal(data.rows[0].availability,'review_required');
 assert.deepEqual(data.rows[0].reasons,['travel_evidence_missing']);
 assert.deepEqual(data.rows[0].travelGaps,[
  {direction:'previous',gapMinutes:15,siteRelation:'different_recorded_property',readiness:'travel_evidence_missing'},
  {direction:'next',gapMinutes:0,siteRelation:'property_unknown',readiness:'travel_evidence_missing'}
 ]);
 assert.match(c.calls[0].sql,/neighbour.company_id=v.company_id AND neighbour.assigned_user_id=s.id::uuid/);
 assert.match(c.calls[0].sql,/neighbour.scheduled_end>=v.scheduled_start-interval '24 hours'/);
 assert.match(c.calls[0].sql,/neighbour.scheduled_start<=v.scheduled_end\+interval '24 hours'/);
 assert.match(c.calls[0].sql,/neighbour_job.company_id=neighbour.company_id/);
 const same=await readVisitDispatchPreview(db([snapshot([staff(U,false,{hours,previousVisit:{gapMinutes:0,siteRelation:'same_recorded_property'}})])]),A,U,input);
 assert.equal(same.rows[0].availability,'within_recorded_hours_no_observed_conflict');
 assert.equal(same.rows[0].travelGaps[0].readiness,'same_property_recorded');
 for(const invalid of [undefined,{gapMinutes:-1,siteRelation:'property_unknown'},{gapMinutes:1441,siteRelation:'property_unknown'},{gapMinutes:0,siteRelation:'invented'}]){
   await assert.rejects(readVisitDispatchPreview(db([snapshot([staff(U,false,{previousVisit:invalid})])]),A,U,input),/Invalid travel gap evidence/);
 }
});
