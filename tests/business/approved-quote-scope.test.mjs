import test from 'node:test';
import assert from 'node:assert/strict';
import {approvedQuoteScope} from '../../server/modules/business/approved-quote-scope.mjs';
const id='00000000-0000-4000-8000-000000000001';
const q={status:'approved',service_id:id,service_name:' Regular clean ',service_version:2,duration_minutes:90,notes:'private',total_cents:25000};
const line={id,serviceName:'Oven clean',serviceVersion:1,quantity:2,durationMinutes:45,totalMinor:1234};
test('historical catalogue scope includes no commercial or private data',()=>{
 const before=JSON.stringify(q);
 assert.equal(approvedQuoteScope(q),'Approved service scope (quoted durations):\n1 × Regular clean — 90 min per unit');
 assert.equal(JSON.stringify(q),before);
});
test('multiline scope retains original order, quantities and duration',()=>{
 assert.equal(approvedQuoteScope({status:'approved',multiline_snapshot:{version:1,lines:[line]}}),'Approved service scope (quoted durations):\n2 × Oven clean — 45 min per unit');
});
test('legacy approved quote with no service facts remains unknown',()=>{
 assert.equal(approvedQuoteScope({status:'approved',notes:'Private estimate notes'}),null);
});
test('bad, ambiguous or unapproved facts fail closed',()=>{
 for(const bad of [{...q,status:'sent'},{...q,service_name:'bad\nline'},{...q,service_version:0},{...q,duration_minutes:4},
 {status:'approved',multiline_snapshot:{version:2,lines:[line]}},{status:'approved',multiline_snapshot:{version:1,lines:[line,line]}},
 {status:'approved',multiline_snapshot:{version:1,lines:[{...line,quantity:'2'}]}}]){
  assert.throws(()=>approvedQuoteScope(bad),/scope requires reconciliation/);
 }
});
