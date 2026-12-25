import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readNativeVisitMarker,prepareNativeVisit,confirmNativeVisit,sameNativeVisitMarker } from '../../client/src/lib/native-visit-recovery.ts';
const companyId='11111111-1111-1111-1111-111111111111',job='22222222-2222-2222-2222-222222222222',other='33333333-3333-3333-3333-333333333333';
const scope={companyId,actorId:'fixture-owner'};
const interval={start:'2027-01-05T00:00:00Z',end:'2027-01-05T01:00:00Z'};
function store(){
 const values=new Map();
 return {values,getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
}
// Same fake cross-window authority serializes callbacks with the same name.
function fakeLocks(){
 const tails=new Map();
 return {request(name,fn){const previous=tails.get(name)??Promise.resolve();const result=previous.then(fn);tails.set(name,result.catch(()=>{}));return result;}};
}
test('reload restores a minimal scoped pending marker; exact UTC retry reuses the UUID',async()=>{
 const s=store(),locks=fakeLocks(),a=await prepareNativeVisit(s,scope,job,interval,null,locks);
 assert.deepEqual(readNativeVisitMarker(s,scope),a);
 assert.equal((await prepareNativeVisit(s,scope,job,{start:'2027-01-05T10:00:00+10:00',end:'2027-01-05T11:00:00+10:00'},a,locks)).key,a.key);
 assert.equal(readNativeVisitMarker(s,{...scope,actorId:'other-actor'}),null);
 assert.equal(readNativeVisitMarker(s,{...scope,companyId:other}),null);
 const raw=[...s.values.values()][0];assert.doesNotMatch(raw,/2027-01|fixture-owner|contact|token/);
 await assert.rejects(()=>prepareNativeVisit(s,scope,other,interval,a,locks));
 await assert.rejects(()=>prepareNativeVisit(s,scope,job,{...interval,end:'2027-01-05T02:00:00Z'},a,locks));
 await assert.rejects(()=>confirmNativeVisit(s,scope,{...a,key:other},locks));assert.ok(sameNativeVisitMarker(readNativeVisitMarker(s,scope),a));
 await confirmNativeVisit(s,scope,a,locks);assert.equal(readNativeVisitMarker(s,scope),null);
 assert.notEqual((await prepareNativeVisit(s,scope,job,interval,null,locks)).key,a.key,'distinct deliberate operation may reuse interval');
});
test('corrupt, invalid interval or unavailable marker storage never authorizes dispatch',async()=>{
 const locks=fakeLocks(),bad=store();bad.getItem=()=>'{bad';
 assert.throws(()=>readNativeVisitMarker(bad,scope));
 await assert.rejects(()=>prepareNativeVisit(bad,scope,job,interval,null,locks));
 const blocked=store();blocked.setItem=()=>{};
 await assert.rejects(()=>prepareNativeVisit(blocked,scope,job,interval,null,locks));
 await assert.rejects(()=>prepareNativeVisit(store(),scope,job,{start:interval.end,end:interval.start},null,locks));
});
test('existing mounted native workspace sends keyed visit operation and never clears marker on list review',()=>{
 const page=readFileSync(new URL('../../client/src/pages/BusinessJobsPage.tsx',import.meta.url),'utf8');
 assert.match(page,/prepareNativeVisit\(window\.localStorage,scope,op\.jobId,op\.body,before\)/);
 assert.match(page,/idempotencyKey:marker\.key/);
 assert.match(page,/verifyJobMutationReceipt\(body\.data,companyId,op\);\s*if\(marker\)\{await confirmNativeVisit/);
 assert.match(page,/Retry exact visit/);
 assert.doesNotMatch(page,/Refresh and reconcile|I checked the visit list and am ready to continue/);
 const route=readFileSync(new URL('../../server/routes/core/business-workflow-routes.ts',import.meta.url),'utf8');
 assert.match(route,/if\(raw===undefined\)return \{\.\.\.fields,key:null\}/);
 assert.match(route,/uuid\.safeParse\(raw\)\.success/);
 assert.match(route,/createJobVisitOnce\(c,co,actor,i\.jobId,i\.key,i\.start,i\.end,"native"\)/);
});

test('two concurrent windows share the exact key; stale confirmation cannot delete a fresh operation',async()=>{
 const s=store(),locks=fakeLocks();
 const [a,b]=await Promise.all([prepareNativeVisit(s,scope,job,interval,null,locks),prepareNativeVisit(s,scope,job,interval,null,locks)]);
 assert.equal(a.key,b.key);
 await confirmNativeVisit(s,scope,a,locks);
 // A previous retry no longer owns the marker after another tab confirms it.
 await assert.rejects(()=>prepareNativeVisit(s,scope,job,interval,b,locks));
 assert.equal(readNativeVisitMarker(s,scope),null);
 const fresh=await prepareNativeVisit(s,scope,job,interval,null,locks);
 assert.notEqual(fresh.key,a.key);
 await assert.rejects(()=>confirmNativeVisit(s,scope,b,locks));
 assert.ok(sameNativeVisitMarker(readNativeVisitMarker(s,scope),fresh));
 const unsupported=store();
 await assert.rejects(()=>prepareNativeVisit(unsupported,scope,job,interval,null,{}));
 assert.equal(readNativeVisitMarker(unsupported,scope),null);
});
