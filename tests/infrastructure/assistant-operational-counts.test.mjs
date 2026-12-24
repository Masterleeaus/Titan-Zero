import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import express from 'express';
import { businessCountDefinition, readBusinessCount, BUSINESS_COUNT_TOOLS, JOB_COUNT_TOOL, UNASSIGNED_VISIT_COUNT_TOOL, PAST_VISIT_COUNT_TOOL, UNBILLED_JOB_COUNT_TOOL, OPEN_JOB_NO_VISIT_COUNT_TOOL, EXPIRED_QUOTE_COUNT_TOOL, EXPIRING_QUOTE_COUNT_TOOL, DRAFT_INVOICE_COUNT_TOOL } from '../../server/intelligence/assistant-business-read.ts';
import { answerCustomerRead } from '../../server/intelligence/assistant-customer-read.ts';
import { createToolRegistry } from '../../server/workforce/runtime/tool-registry.ts';
import { registerAssistantReadRoutes } from '../../server/routes/core/assistant-read-routes.ts';
import { setActiveWorkforceRuntime } from '../../server/workforce/runtime/compose.ts';

const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const context={companyId:A,actorId:'owner-a',purpose:'assistant',nowMs:100};
const cases=[
 [UNASSIGNED_VISIT_COUNT_TOOL,'unassigned visit count','unassigned_visits',2],
 [PAST_VISIT_COUNT_TOOL,'past scheduled visit count','past_scheduled_visits',1],
 [UNBILLED_JOB_COUNT_TOOL,'completed unbilled job count','completed_unbilled_jobs',3],
 [OPEN_JOB_NO_VISIT_COUNT_TOOL,'open job without visit count','open_jobs_no_visit',4],
 [EXPIRED_QUOTE_COUNT_TOOL,'sent quote past expiry count','sent_quotes_past_expiry',5],
 [EXPIRING_QUOTE_COUNT_TOOL,'expiring quote count','expiring_sent_quotes',6],
 [DRAFT_INVOICE_COUNT_TOOL,'draft invoice count','draft_service_invoices',7],
];
function fixture(role='owner', tenant=A, summaryTenant=A){
 const seen=[];
 const db={async query(sql,args){seen.push({sql,args});if(seen.length===1)return {rows:[{tenant,role}]};
 assert.match(sql,/WITH authority/);assert.match(sql,/visit_unassigned/);assert.match(sql,/completed_unbilled/);assert.doesNotMatch(sql,/\b(?:INSERT|UPDATE|DELETE)\b/i);
 assert.deepEqual(args,[A]);return {rows:[{companyId:summaryTenant,observedAt:new Date('2026-12-23T00:00:00Z'),items:[{key:'visit_unassigned',count:'2'},{key:'visit_past_scheduled',count:'1'},{key:'completed_unbilled',count:'3'},{key:'open_job_no_visit',count:'4'},{key:'quote_past_expiry',count:'5'},{key:'quote_expiring',count:'6'},{key:'invoice_draft',count:'7'}]}]};}};
 return {db,seen};
}
test('each operational read reuses the canonical exception summary and denies foreign or non-admin access',async()=>{
 for(const [tool,,,count] of cases){
  const {db,seen}=fixture();assert.equal(await readBusinessCount(db,A,context.actorId,tool),count);assert.equal(seen.length,2);
  for(const [role,tenant] of [['member',A],['owner',B],['manager',A]]){
   const invalid=fixture(role,tenant);await assert.rejects(readBusinessCount(invalid.db,A,context.actorId,tool),/denied/);assert.equal(invalid.seen.length,1);
  }
  await assert.rejects(readBusinessCount(fixture('owner',A,B).db,A,context.actorId,tool),/scope mismatch/);
 }
 assert.equal(new Set(BUSINESS_COUNT_TOOLS).size,BUSINESS_COUNT_TOOLS.length);
});
function registryFor(reads, policy){
 const deny=async()=>{throw Error('approval not expected');};
 return createToolRegistry({gate:{gateAction:deny,readApproval:deny,claimApproval:deny},audit:{record(){}},redact:v=>v,companyPolicy:policy});
}
test('recognized absent or policy-denied exception tools never become model candidates',async()=>{
 const registry=registryFor([]);
 registry.register(businessCountDefinition(JOB_COUNT_TOOL,async()=>0));
 for(const [tool,question] of cases){
  assert.deepEqual(await answerCustomerRead(registry,context,question),{kind:'unavailable'});
  const blocked=registryFor([],{deniedTools:[tool]});blocked.register(businessCountDefinition(tool,async()=>{assert.fail('denied tool ran');}));
  assert.deepEqual(await answerCustomerRead(blocked,context,question),{kind:'unavailable'});
 }
});
test('mounted Assistant answers each new operational question through existing registry with zero model calls',async()=>{
 const reads=[],registry=registryFor(reads);
 for(const [tool,,,count] of cases)registry.register(businessCountDefinition(tool,async(co,actor,id)=>{reads.push([co,actor,id]);return count;}));
 const unexpected=()=>{assert.fail('verified operational questions must not call a model');};
 setActiveWorkforceRuntime({draftForActor:unexpected,draftForTeam:unexpected,draftForBusiness:unexpected});
 const app=express();app.use(express.json());registerAssistantReadRoutes(app,{registry,authenticate(req,_res,next){req.userId=context.actorId;req.user={id:context.actorId,companyId:A};next();},requireMember(_req,_res,next){next();}});
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 try{
  for(const [tool,text,source,count] of cases){
   const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/desk/assistant/read',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text})});
   assert.equal(res.status,200);const data=(await res.json()).data;assert.equal(data.kind,'answer');assert.equal(data.source,source);assert.equal(data.count,count);
   assert.deepEqual(reads.at(-1),[A,context.actorId,tool]);
  }
  assert.equal(reads.length,cases.length);
 }finally{setActiveWorkforceRuntime(null);await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});}
});


test('production registration uses the complete canonical Assistant count catalogue in a pinned tenant read', () => {
 const source=readFileSync(new URL('../../server/routes/core/workforce-comms-routes.ts',import.meta.url),'utf8');
 assert.match(source,/for \(const tool of BUSINESS_COUNT_TOOLS\)/);
 assert.match(source,/assistantRegistry\.register\(businessCountDefinition\(tool, \(companyId, actorId, capability, signal\) => withTenant\(pool, companyId, async client => \{/);
 assert.match(source,/return readBusinessCount\(client, companyId, actorId, capability\)/);
 assert.match(source,/registerAssistantReadRoutes\(app, \{ registry: assistantRegistry, authenticate: authenticateToken as RequestHandler, requireMember: customerAccess\(pool\) as RequestHandler \}\)/);
});
