import test from 'node:test';
import assert from 'node:assert/strict';
import {jobCostInputs,costAssessmentPayload,validatedJobFinancialSummary,verifiedCostAssessmentReceipt,jobFinancialPath,jobFinancialMoney} from '../../client/src/lib/business-job-form.ts';
const co='11111111-1111-4111-8111-111111111111',j='22222222-2222-4222-8222-222222222222';
const costs=labour=>({labour,materials:0,equipment:0,transport:0,overhead:0,other:0});
const s={companyId:co,jobId:j,currency:'AUD',version:1,estimated:costs(8000),actual:costs(null),varianceByBucket:{labour:null,materials:0,equipment:0,transport:0,overhead:0,other:0},estimatedTotal:8000,actualTotal:null,soldExTax:10000,billedExTax:10000,collectedGross:4400,variance:null,grossContribution:null,billingReconciliationRequired:false,costReconciliationRequired:false};
test('cost forms preserve explicit zero versus unknown and exact cents',()=>{
 const estimated=jobCostInputs(s.estimated),actual=jobCostInputs(s.actual);
 assert.equal(actual.labour,'');assert.equal(actual.materials,'0.00');
 const p=costAssessmentPayload(s,estimated,{...actual,labour:'120.01'});
 assert.equal(p.actual.labour,12001);assert.equal(p.actual.materials,0);assert.equal(p.expectedVersion,1);
 assert.equal(costAssessmentPayload(s,estimated,actual).actual.labour,null);
 assert.equal(jobFinancialPath(j),'/api/desk/business/jobs/'+j+'/financial-summary');
});
test('unknown, zero, positive and negative amounts display distinctly',()=>{
 assert.equal(jobFinancialMoney(null,'AUD'),'Unknown');assert.equal(jobFinancialMoney(0,'AUD'),'AUD 0.00');assert.equal(jobFinancialMoney(-2000,'AUD'),'−AUD 20.00');
 for(const labour of ['-1','1.001','1e2','NaN','21474836.48']){
  assert.throws(()=>costAssessmentPayload(s,jobCostInputs(s.estimated),{...jobCostInputs(s.actual),labour}));
 }
 assert.throws(()=>costAssessmentPayload({...s,costReconciliationRequired:true},jobCostInputs(s.estimated),jobCostInputs(s.actual)));
});
test('financial read and save receipt bind tenant, job, version and recorded buckets',()=>{
 assert.equal(validatedJobFinancialSummary(s,co,j),s);
 for(const patch of [{jobId:co},{companyId:j},{actualTotal:0},{variance:1},{grossContribution:0},{billingReconciliationRequired:true}]){
  assert.throws(()=>validatedJobFinancialSummary({...s,...patch},co,j));
 }
 const p=costAssessmentPayload(s,jobCostInputs(s.estimated),{...jobCostInputs(s.actual),labour:'120'});
 const saved={...s,version:2,actual:p.actual,varianceByBucket:{...s.varianceByBucket,labour:4000},actualTotal:12000,variance:4000,grossContribution:-2000};
 assert.equal(verifiedCostAssessmentReceipt(saved,s,p),saved);
 for(const patch of [{version:1},{jobId:co},{actual:costs(11000),varianceByBucket:{...saved.varianceByBucket,labour:3000},actualTotal:11000,variance:3000,grossContribution:-1000}]){
  assert.throws(()=>verifiedCostAssessmentReceipt({...saved,...patch},s,p));
 }
});
