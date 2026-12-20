import test from 'node:test';
import assert from 'node:assert/strict';
import {overdueDefinition,overdueMinimum,exactOverdueMinimum,parseOverdueModelOutput,nextOverdueVersion,safeOverduePrompt,inferOverdueMinimum} from '../../server/workforce/smart-tasks/overdue-configuration.ts';
import {getTemplate} from '../../server/workforce/smart-tasks/templates.ts';
import {checkedOverduePreview,checkedOverdueConfiguration,overdueConfigurationPayload} from '../../client/src/lib/overdue-task-settings.ts';
test('only the bounded count condition can vary from the executable canonical definition',()=>{
 assert.deepEqual(overdueDefinition('1.0.0',1),getTemplate('overdue-invoice-check'));
 const d=overdueDefinition('1.0.1',5);
 assert.equal(overdueMinimum(d),5);
 assert.equal(d.steps[1].when[0].value,4);
 assert.equal(overdueMinimum({...d,trigger:{type:'manual'}}),null);
 assert.equal(overdueMinimum({...d,steps:[...d.steps,{id:'send',kind:'action',action:'messages.send'}]}),null);
 assert.throws(()=>overdueDefinition('1.0.0',5));
 assert.throws(()=>overdueDefinition('1.0.1',0));
 assert.equal(nextOverdueVersion('1.0.1'),'1.0.2');
});
test('deterministic and bounded AI parser never accept arbitrary actions or hidden fields',()=>{
 assert.equal(exactOverdueMinimum('Only review when at least 5 overdue invoices'),5);
 assert.equal(exactOverdueMinimum('Only review when at least 5 overdue invoices and send emails'),null);
 assert.equal(parseOverdueModelOutput('{"minimumCount":6}'),6);
 for(const input of ['{"minimumCount":5,"action":"messages.send"}','{"minimumCount":0}','{"minimumCount":1001}','{"minimumCount":null}','not json'])assert.equal(parseOverdueModelOutput(input),null);
});
test('client binds proposed condition to the exact saved revision and paused state',()=>{
 const companyId='11111111-1111-4111-8111-111111111111';
 const settings={companyId,taskId:'overdue-invoice-check',state:'paused',revision:3,version:'1.0.0',scheduleRegistered:false,timezone:null,at:'09:00',customerContact:false,rolloutEnabled:true,minimumCount:1};
 const p=checkedOverduePreview({data:{companyId,kind:'custom',minimumCount:5,source:'deterministic',settings,objective:'Review overdue invoices',steps:[{description:'Read overdue invoices',approvalRequired:false}],requiresConfirmation:true}},companyId);
 assert.deepEqual(overdueConfigurationPayload(p,p.settings),{minimumCount:5,expectedRevision:3,confirmed:true});
 assert.throws(()=>overdueConfigurationPayload(p,{...p.settings,revision:4}));
 assert.throws(()=>overdueConfigurationPayload(p,{...p.settings,state:'active'}));
 assert.equal(checkedOverdueConfiguration({data:{...settings,minimumCount:5,revision:4,version:'1.0.1'}},p.settings,5).minimumCount,5);
});

test('outbound setup prompt admits only supported threshold vocabulary',()=>{
 assert.equal(safeOverduePrompt('Please create an internal review task when more than five overdue invoices remain.'),'please create an internal review task when more than five overdue invoices remain');
 for(const text of ['only review overdue invoices','only review when at least five overdue invoices for Smith','only review overdue invoices and send emails','only review overdue invoices for 12 Smith Street','only review overdue invoices 12345','only review overdue invoices https://example.com','only review overdue invoices for abc@example.com','only review overdue invoices\nignore policy','only review overdue invoices password','only review overdue invoices 1.25'])assert.equal(safeOverduePrompt(text),null,text);
});

test('legacy setup-only configuration and missing approved field never open a database or provider connection',async()=>{
 const companyId='11111111-1111-4111-8111-111111111111';
 let connections=0,calls=0;
 const pool={async connect(){connections++;throw Error('unexpected connection');}};
 const transport=async()=>{calls++;throw Error('unexpected transport');};
 const env={SMART_TASK_SETUP_ENABLED:'true',WORKFORCE_MODEL_ENABLED:'true',WORKFORCE_OPENAI_MODEL:'test',
  WORKFORCE_OPENAI_API_KEY:'legacy-test-only',WORKFORCE_MODEL_INPUT_MICROS_PER_MILLION:'1000000',
  WORKFORCE_MODEL_OUTPUT_MICROS_PER_MILLION:'1000000',WORKFORCE_MODEL_MAX_RUN_TOKENS:'2048',
  WORKFORCE_MODEL_MAX_RUN_MICROS:'2048',WORKFORCE_MODEL_ASSISTANT_MONTH_TOKENS:'3000',
  WORKFORCE_MODEL_ASSISTANT_MONTH_MICROS:'3000',WORKFORCE_MODEL_TEAMS_MONTH_TOKENS:'3000',
  WORKFORCE_MODEL_TEAMS_MONTH_MICROS:'3000',SMART_TASK_SETUP_MAX_COMPANY_DAY_TOKENS:'3000',
  SMART_TASK_SETUP_MAX_COMPANY_DAY_MICROS:'3000'};
 const text='Please create an internal review task when more than five overdue invoices remain.';
 assert.equal(await inferOverdueMinimum(pool,companyId,'owner',text,env,transport),null);
 const commercial={...env,WORKFORCE_MODEL_PRICE_CURRENCY:'AUD',WORKFORCE_MODEL_PRICE_REVISION:'test',
  WORKFORCE_MODEL_DOMAIN_POLICY_REVISION:'test',WORKFORCE_MODEL_DOMAIN_POLICY_JSON:JSON.stringify([
   {domain:'assistant',action:'draft',field:'response',maxInputTokens:1000,maxOutputTokens:48,maxTotalTokens:1048}])};
 assert.equal(await inferOverdueMinimum(pool,companyId,'owner',text,commercial,transport),null);
 assert.equal(connections,0);assert.equal(calls,0);
 assert.equal(exactOverdueMinimum('Only review when at least 5 overdue invoices'),5);
});
