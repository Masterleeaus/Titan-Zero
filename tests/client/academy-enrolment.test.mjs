import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEnrollmentGuard,enrollmentSelection,enrollmentReceipt,submitEnrollment } from '../../client/src/lib/academy-enrolment.ts';
const companyId='11111111-1111-1111-1111-111111111111',other='22222222-2222-2222-2222-222222222222',learnerId='33333333-3333-3333-3333-333333333333';
const manager={companyId,actorId:'fixture-owner',role:'owner'},member={...manager,role:'member'};
const row={companyId,id:learnerId,name:'Synthetic staff',role:'member'},courseId='residential';
test('manager selection requires exact current eligible same-company staff and course',()=>{
 for(const role of ['owner','admin'])assert.deepEqual(enrollmentSelection([row],learnerId,courseId,{...manager,role},true),{learnerId});
 for(const options of [
 [[],learnerId,courseId,manager,true], [[{...row,companyId:other}],learnerId,courseId,manager,true], [[row,row],learnerId,courseId,manager,true],
 [[row],other,courseId,manager,true],[[row],learnerId,'handyman',manager,true],[[row],learnerId,'../other',manager,true],
 [[row],learnerId,courseId,member,true],[[row],learnerId,courseId,manager,false]
 ])assert.throws(()=>enrollmentSelection(...options));
});
test('receipt means only active enrolment of exact selected course and learner',()=>{
 const data={courseId,learnerId,status:'ACTIVE'};
 assert.equal(enrollmentReceipt({data},courseId,learnerId),true);
 for(const body of [null,{},{data:{...data,status:'COMPLETED'}},{data:{...data,learnerId:other}},{data:{...data,courseId:'commercial'}},{data:{...data,score:100}},{data,extra:true}])assert.equal(enrollmentReceipt(body,courseId,learnerId),false);
});
test('guard survives view change, rejects duplicates and cross-actor uncertainty does not leak',()=>{
 const guard=createEnrollmentGuard(),events=[];
 const unsub=guard.subscribe(()=>events.push(guard.status(manager)));
 assert.equal(guard.begin(member),false);assert.equal(guard.begin(manager),true);assert.equal(guard.begin(manager),false);
 assert.equal(guard.status({...manager,companyId:other}),'idle');assert.equal(guard.status({...manager,actorId:'other-actor'}),'idle');
 guard.finish(manager,'unknown');assert.equal(guard.status(manager),'unknown');assert.equal(guard.begin(manager),false);assert.equal(guard.acknowledge(member),false);assert.equal(guard.acknowledge(manager),true);
 assert.equal(guard.begin(manager),true);guard.finish(manager,'active');assert.equal(guard.status(manager),'idle');unsub();
 assert.deepEqual(events,['pending','unknown','idle','pending','idle']);
});
async function run({status=200,body={data:{courseId,learnerId,status:'ACTIVE'}},staleBefore=false,staleAfter=false,networkError=false,aborted=false}={}){
 const captured='Bearer synthetic',controller=new AbortController();let current=staleBefore?'Bearer other':captured,calls=[];
 if(aborted)controller.abort();
 const input={courseId,learnerId,captured,currentHeader:()=>current,signal:controller.signal,request:async(url,init)=>{
   calls.push({url,init});if(networkError)throw Error('fixture loss');return{status,json:async()=>{if(staleAfter)current='Bearer other';return body;}};
 }};
 let result;try{result=await submitEnrollment(input);}catch{result='thrown';}
 return {result,calls};
}
test('one explicit bearer-pinned enrolment accepts only exact 200 receipt',async()=>{
 const r=await run();assert.equal(r.result,'active');assert.equal(r.calls.length,1);const c=r.calls[0];
 assert.equal(c.url,'/api/academy/courses/residential/enrolments');assert.equal(c.init.method,'POST');assert.equal(c.init.headers.Authorization,'Bearer synthetic');assert.equal(c.init.credentials,'omit');assert.equal(c.init.cache,'no-store');assert.equal(c.init.redirect,'error');assert.deepEqual(JSON.parse(c.init.body),{learnerId});
 for(const options of [{staleBefore:true},{aborted:true}]){const r=await run(options);assert.equal(r.result,'thrown');assert.equal(r.calls.length,0);}
 for(const status of [400,401,403,409]){const r=await run({status});assert.equal(r.result,'refused');assert.equal(r.calls.length,1);}
 for(const options of [{status:404},{status:429},{status:500},{status:503},{staleAfter:true},{body:{data:{courseId,learnerId,status:'COMPLETED'}}},{body:null}]){
   const r=await run(options);assert.equal(r.result,'unknown');assert.equal(r.calls.length,1);}
 const lost=await run({networkError:true});assert.equal(lost.result,'thrown');assert.equal(lost.calls.length,1);
});
test('mounted Academy keeps manager-only explicit enrolment apart from course reading',()=>{
 const page=readFileSync(new URL('../../client/src/pages/AcademyPage.tsx',import.meta.url),'utf8');
 const panel=readFileSync(new URL('../../client/src/components/academy/AcademyEnrolmentPanel.tsx',import.meta.url),'utf8');
 const route=readFileSync(new URL('../../server/routes/core/academy-content-routes.ts',import.meta.url),'utf8');
 assert.match(page,/<AcademyEnrolmentPanel scope=\{scope\}/);
 assert.match(page,/confirmed\.current = null/);
 assert.match(panel,/academyManager\(scope.role\)/);
 assert.match(panel,/academyEnrollmentGuard\.begin\(scope\)/);
 assert.match(panel,/submitEnrollment\(/);
 assert.match(panel,/No automatic retry/);
 assert.match(panel,/Assign selected course/);
 assert.match(route,/\/api\/academy\/courses\/:courseId\/enrolments/);
 assert.match(route,/academy\.assignCourse\(\{ companyId: scope\.companyId, actorId: scope\.userId, learnerId, courseId \}\)/);
});
