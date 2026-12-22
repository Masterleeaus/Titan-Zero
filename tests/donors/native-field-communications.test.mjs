import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const root=fileURLToPath(new URL('../../vendor/field-communications/',import.meta.url));
const repo=fileURLToPath(new URL('../../',import.meta.url));
const files=['PROVENANCE-comms.json','PROVENANCE-sms.json','PROVENANCE-email.json'].flatMap(n=>JSON.parse(readFileSync(join(root,n),'utf8')).files);
test('communications and email sources retain 36 original blobs',()=>{
 assert.equal(files.length,36);
 assert.equal(new Set(files.map(f=>f.destination)).size,36);
 assert.equal(files.filter(f=>f.destination.endsWith('.test.ts')).length,12);
 for(const f of files){
  assert.ok(f.destination.startsWith('vendor/field-communications/'));
  const bytes=readFileSync(join(repo,f.destination));
  assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),f.blob,f.destination);
 }
});
test('pure communications policies compile and preserve consent, tenant and review boundaries',{timeout:120000},()=>{
 const tmp=mkdtempSync(join(tmpdir(),'tz-field-comms-'));
 try{
  writeFileSync(join(tmp,'package.json'),'{"type":"commonjs"}\n');
  const require=createRequire(import.meta.url);
  const tsc=require.resolve('typescript/bin/tsc');
  const src=join(root,'apps/web/lib');
  const names=['communications/contracts','communications/idempotency','communications/inbound','communications/thread-projection','communications/voice-call','sms/consent','sms/keywords','sms/settings'];
  const env={...process.env};
  delete env.NODE_TEST_CONTEXT;
  const compile=spawnSync(process.execPath,[tsc,'--target','ES2022','--module','CommonJS','--moduleResolution','Node','--strict','--skipLibCheck','--rootDir',src,'--outDir',tmp,...names.map(n=>join(src,n+'.ts'))],{cwd:repo,env,encoding:'utf8',timeout:90000,maxBuffer:4*1024*1024});
  assert.equal(compile.status,0,compile.error?.message||compile.stdout+'\n'+compile.stderr);
  const c=require(join(tmp,'communications/contracts.js'));
  const {routeInboundCommunication}=require(join(tmp,'communications/inbound.js'));
  const {projectCommunicationThread}=require(join(tmp,'communications/thread-projection.js'));
  const {detectSmsKeyword}=require(join(tmp,'sms/keywords.js'));
  const {resolveTenantSmsSettings,tenantSmsWebhookKeyMatches}=require(join(tmp,'sms/settings.js'));
  const allowed={consent:'granted',opted_out:false,quiet_hours:false,channel_allowed:true,privacy_allowed:true,funding_allowed:true,authority_allowed:true};
  assert.deepEqual(c.evaluateOutboundCommunicationPolicy(allowed),{allowed:true});
  assert.deepEqual(c.evaluateOutboundCommunicationPolicy({...allowed,opted_out:true}),{allowed:false,reason:'opted-out'});
  assert.deepEqual(c.evaluateOutboundCommunicationPolicy({...allowed,consent:'unknown'}),{allowed:false,reason:'consent-required'});
  for(const k of ['channel_allowed','privacy_allowed','funding_allowed','authority_allowed'])assert.equal(c.evaluateOutboundCommunicationPolicy({...allowed,[k]:false}).allowed,false);
  assert.equal(c.evaluateOutboundCommunicationPolicy({...allowed,quiet_hours:true}).allowed,false);
  const msg={id:'m1',company_id:'company-a',conversation_id:'c1',correlation_id:'corr1',channel:'sms',direction:'inbound',participants:[{address:'test'}],created_at:'2026-12-19T00:00:00Z',provenance:{source:'test'}};
  assert.throws(()=>c.assertCommunicationEnvelope({...msg,company_id:''}),/company_id/);
  assert.equal(c.communicationIdempotencyKey(msg),'company-a:sms:corr1:m1');
  const routed=routeInboundCommunication({message:msg,classification:{kind:'business',confidence:'low',intent:'approval'}});
  assert.equal(routed.requires_human_review,true);
  assert.equal(routed.execution_authority,false);
  const thread=projectCommunicationThread({company_id:'company-a',conversation_id:'c1',messages:[msg,{...msg,id:'m2',company_id:'company-b'},{...msg,id:'m3',conversation_id:'c2'}]});
  assert.deepEqual(thread.messages.map(m=>m.id),['m1']);
  for(const word of ['STOP','UNSUBSCRIBE','END'])assert.equal(detectSmsKeyword(word),'stop');
  assert.equal(detectSmsKeyword('please stop by tomorrow'),null);
  const settings=resolveTenantSmsSettings({sms_enabled:false,sms_webhook_key:'test-key'});
  assert.equal(settings.enabled,false);
  assert.equal(tenantSmsWebhookKeyMatches(settings,'test-key'),true);
  assert.equal(tenantSmsWebhookKeyMatches(settings,'wrong'),false);
 }finally{rmSync(tmp,{recursive:true,force:true});}
});
// Original Vitest files and snapshots are preserved, not represented as
// executed. Provider, database and model adapters deliberately not imported.
