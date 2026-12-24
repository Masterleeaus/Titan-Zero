// #1358 source/denial-only regression: no real voice, provider, DB or legacy mutation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { mountLegacyCrmHold, legacyCrmWritesHeld, isRetiredCrmPath } from '../../server/connectors/leads/legacy-crm-hold.ts';
import { legacyAppointmentWritesHeld } from '../../server/modules/comms/legacy-appointment-hold.ts';
import { isNativeDeskCustomerPath } from '../../server/routes/core/customer-transaction-access.ts';
import { isRetiredDashboardPath } from '../../server/routes/core/legacy-dashboard-hold.ts';
import { isNativeV1Path } from '../../server/api/v1/native-auth.ts';
import { isRetiredAnalyticsPath } from '../../server/routes/core/legacy-analytics-hold.ts';
import { saveCallLead, normalizeCallDirection } from '../../server/connectors/leads/call-lead.ts';
import { normalizePhone as normalizeInboxPhone } from '../../server/connectors/leads/lead-intake.ts';
import { createMemoryLeadInboxStore } from '../../server/connectors/leads/intake-lead-store.ts';
const read = path => readFileSync(new URL('../../'+path,import.meta.url),'utf8');
const processorPath='server/engines/crm/lead-processor.service.ts';
const processor=read(processorPath);
const parsed=ts.createSourceFile(processorPath, processor, ts.ScriptTarget.Latest, true);
function method(name) {
  let found;
  function visit(node){if(ts.isMethodDeclaration(node)&&node.name?.getText(parsed)===name){assert.equal(found,undefined);found=node.getText(parsed);}ts.forEachChild(node,visit);}
  visit(parsed);assert.ok(found,name);return found;
}
function isolatedMethod(names, globals){
  const source=(Array.isArray(names)?names:[names]).map(method).join('\n');
  const code=ts.transpileModule(`class Subject { ${source} }`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
  return runInNewContext(code+'\nSubject;',globals,{codeGeneration:{strings:false,wasm:false},timeout:1000});
}
const logger={info(){},warn(){},error(){}};
const forbidden=()=>assert.fail('retired CRM or calendar work must never run');
const COMPANY='11111111-1111-4111-8111-111111111111';
const fixture={id:'synthetic-call',engine:'synthetic',userId:'synthetic-owner',companyId:COMPANY,phoneNumber:'+61400111222',firstName:'Synthetic',lastName:'Contact',callDirection:'incoming',status:'completed',duration:60,aiSummary:'Synthetic clean enquiry'};
const qualification={qualified:true,category:'warm',score:50,hasAppointment:false,hasFormSubmission:false,hasTransfer:false,hasCallback:false};

test('retired CRM prefix uses native auth and returns no-store 410 without legacy routing',()=>{
  const calls=[];const auth=()=>{};
  mountLegacyCrmHold({use:(...args)=>calls.push(args)},auth);
  assert.equal(calls.length,1);
  const [prefix,cache,nativeActorOnly,authenticate,deny]=calls[0];
  assert.equal(prefix,'/api/crm');assert.equal(authenticate,auth);
  const headers={};let next=0;cache({}, {setHeader:(k,v)=>headers[k]=v},()=>next++);
  assert.equal(next,1);assert.equal(headers['Cache-Control'],'no-store');
  let refused;nativeActorOnly({teamMember:{userId:'parent'}},{status:status=>({json:body=>{refused={status,body};}})},forbidden);
  assert.equal(refused.status,403);nativeActorOnly({}, {},()=>next++);assert.equal(next,2);
  let result;deny({}, {status:status=>({json:body=>{result={status,body};}})});
  assert.equal(result.status,410);assert.equal(result.body.code,'LEGACY_CRM_RETIRED');assert.equal(Object.hasOwn(result.body,'data'),false);
  const source=read('server/routes/core/crm-public-routes.ts');
  assert.match(source,/mountLegacyCrmHold\(app, routeContext\.authenticateToken as RequestHandler\)/);
  assert.doesNotMatch(source,/crmRoutes|authenticateHybrid/);
  assert.match(source,/app\.use\("\/api\/public", publicWidgetRoutes\)/);
});

test('actual completed call method only saves canonical intake, returning receipt or truthful null',async()=>{
  let saves=0;let fail=false;const store=createMemoryLeadInboxStore();
  const Subject=isolatedMethod(['processCall','resolveLeadPhone','isValidPhone','normalizePhone'],{logger,legacyCrmWritesHeld,normalizeInboxPhone,normalizeCallDirection,pool:{},createPostgresLeadInboxStore:()=>store,
    saveCallLead:async(...args)=>{saves++;if(fail)throw Error('synthetic unavailable');return saveCallLead(...args);}});
  Object.assign(Subject,{LOG_PREFIX:'test',meetsQualityThreshold:()=>({passed:true}),qualifyCall:async()=>qualification,generateNextAction:()=> 'Review intake',updateCallClassification:forbidden,findExistingLead:forbidden,updateExistingLead:forbidden,createLeadFromCall:forbidden});
  const first=await Subject.processCall(fixture);assert.ok(first.leadId);assert.equal(first.qualification,qualification);
  assert.equal((await Subject.processCall(fixture)).leadId,first.leadId);
  assert.equal(store.all().length,1);assert.equal(store.all()[0].companyId,COMPANY);
  assert.equal((await Subject.processCall({...fixture,companyId:null})).leadId,null);
  assert.equal((await Subject.processCall({...fixture,id:'no-contact',phoneNumber:null,email:null})).leadId,null);
  fail=true;assert.equal((await Subject.processCall({...fixture,id:'failed'})).leadId,null);
  assert.equal(saves,5);assert.equal(store.all().length,1);
  fail=false;
  const business='+61390001111';const inbound='+61400999222';const outbound='+61400999333';
  const incoming={...fixture,id:'inbound',callDirection:'incoming',fromNumber:inbound,toNumber:business,phoneNumber:business};
  const outgoing={...fixture,id:'outbound',callDirection:'outgoing',fromNumber:business,toNumber:outbound,phoneNumber:business};
  assert.ok((await Subject.processCall(incoming)).leadId);assert.ok((await Subject.processCall(outgoing)).leadId);
  assert.equal(store.all().find(row=>row.sourceRef==='call:synthetic:inbound').phone,'0400999222');
  assert.equal(store.all().find(row=>row.sourceRef==='call:synthetic:outbound').phone,'0400999333');
  assert.ok((await Subject.processCall({...incoming,id:'literal-inbound',callDirection:'inbound'})).leadId);
  assert.ok((await Subject.processCall({...outgoing,id:'literal-outbound',callDirection:' OUTBOUND '})).leadId);
  const literalIn=store.all().find(row=>row.sourceRef==='call:synthetic:literal-inbound');
  const literalOut=store.all().find(row=>row.sourceRef==='call:synthetic:literal-outbound');
  assert.equal(literalIn.phone,'0400999222');assert.match(literalIn.message,/^Incoming call/);
  assert.equal(literalOut.phone,'0400999333');assert.match(literalOut.message,/^Outgoing call/);
  assert.equal((await Subject.processCall({...outgoing,id:'invalid-direction',callDirection:'other'})).leadId,null);
  const invalidEmail=await Subject.processCall({...outgoing,id:'invalid-direction-email',callDirection:'other',email:'synthetic@example.invalid'});
  const neutral=store.all().find(row=>row.id===invalidEmail.leadId);assert.equal(neutral.phone,undefined);assert.match(neutral.message,/^Call\./);
  assert.equal((await Subject.processCall({...outgoing,id:'missing',toNumber:null,phoneNumber:'0390001111'})).leadId,null);
  assert.equal((await Subject.processCall({...outgoing,id:'missing-international',toNumber:null,phoneNumber:'0061390001111'})).leadId,null);
  assert.equal((await Subject.processCall({...outgoing,id:'sip',toNumber:'sip:agent@example.invalid'})).leadId,null);
  assert.equal((await Subject.processCall({...outgoing,id:'label',toNumber:'Call123456789'})).leadId,null);
  const emailOnly=await Subject.processCall({...outgoing,id:'email-only',toNumber:null,email:'synthetic@example.invalid'});
  assert.ok(emailOnly.leadId);assert.equal(store.all().find(row=>row.id===emailOnly.leadId).phone,undefined);
  assert.equal(legacyCrmWritesHeld(),true);
});

test('retired calendar provider flags cannot bypass lead quality or query historical appointment PII',async()=>{
  const Quality=isolatedMethod('meetsQualityThreshold',{logger,legacyAppointmentWritesHeld});
  Object.assign(Quality,{LOG_PREFIX:'test',MIN_DURATION_SECONDS:10,MIN_TRANSCRIPT_LENGTH:20});
  const flagged={...fixture,duration:1,transcript:'',aiSummary:'',metadata:{appointmentBooked:true,appointmentData:{id:'synthetic-legacy'}},aiInsights:{primaryOutcome:'appointment_booked'}};
  assert.equal(Quality.meetsQualityThreshold(flagged).passed,false);
  assert.equal(Quality.meetsQualityThreshold({...flagged,metadata:{formSubmitted:true}}).passed,true);
  const categories={APPOINTMENT_BOOKED:'appointment_booked',FORM_SUBMITTED:'form_submitted',CALL_TRANSFER:'call_transfer',NEED_FOLLOW_UP:'need_follow_up',HOT:'hot',WARM:'warm',NEUTRAL:'neutral',COLD:'cold'};
  const Qualifier=isolatedMethod('qualifyCall',{logger,legacyAppointmentWritesHeld,AI_LEAD_CATEGORIES:categories});
  Object.assign(Qualifier,{LOG_PREFIX:'test',extractEngagementScore:()=>50,checkAppointmentBooked:forbidden,extractAppointmentData:forbidden,checkAppointmentInDatabase:forbidden,
    checkFormSubmitted:(_call,meta)=>meta.formSubmitted===true,extractFormData:()=>({synthetic:true}),checkNeedsFollowUp:()=>false});
  const held=await Qualifier.qualifyCall(flagged);assert.equal(held.hasAppointment,false);assert.equal(held.appointmentData,undefined);assert.equal(held.category,'warm');
  const form=await Qualifier.qualifyCall({...flagged,metadata:{formSubmitted:true}});assert.equal(form.category,'form_submitted');assert.equal(form.hasAppointment,false);
  const transferred=await Qualifier.qualifyCall({...flagged,wasTransferred:true});assert.equal(transferred.category,'call_transfer');
});


test('global legacy team adapter bypasses exactly the retired CRM prefix before native auth',()=>{
  const adapter=read('server/plugins/team-management-adapter.ts');
  const file=ts.createSourceFile('team-management-adapter.ts',adapter,ts.ScriptTarget.Latest,true);
  const preserved=file.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='preserveNativeContactsAuth');
  assert.ok(preserved);
  const source=preserved.getText(file).replace(/^export /,'');
  const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
  const preserve=runInNewContext(code+'\npreserveNativeContactsAuth;',{
    isNativeContactsPath:()=>false,isNativeCampaignCorePath:()=>false,isNativeCampaignDispatchPath:()=>false,isRetiredCrmPath,isNativeDeskCustomerPath,isNativeV1Path,isRetiredDashboardPath,isRetiredAnalyticsPath,
  },{codeGeneration:{strings:false,wasm:false},timeout:1000});
  let pluginCalls=0;let nextCalls=0;
  const middleware=preserve((req,_res,next)=>{pluginCalls++;req.headers.authorization='Bearer legacy-parent';next();});
  for(const path of ['/crm','/CRM/','/crm/leads','/api/crm/export/csv','/api/CRM/leads/bulk/delete']){
    const req={path,method:'POST',headers:{authorization:'Bearer original-native'}};
    middleware(req,{},()=>nextCalls++);assert.equal(req.headers.authorization,'Bearer original-native');
  }
  assert.equal(pluginCalls,0);assert.equal(nextCalls,5);
  for(const [method,path] of [['GET','/desk/clients'],['PATCH','/api/desk/clients/id'],['DELETE','/desk/clients/id/properties/property']]){
    const req={path,method,headers:{authorization:'Bearer original-native'}};
    middleware(req,{},()=>nextCalls++);assert.equal(req.headers.authorization,'Bearer original-native');
  }
  assert.equal(pluginCalls,0);assert.equal(nextCalls,8);
  for(const path of ['/crm-extra','/api/crm-extra','/other','/api/public/widget/session/start']){
    const req={path,method:'GET',headers:{authorization:'Bearer original-native'}};
    middleware(req,{},()=>nextCalls++);assert.equal(req.headers.authorization,'Bearer legacy-parent');
  }
  assert.equal(pluginCalls,4);assert.equal(nextCalls,12);
});
