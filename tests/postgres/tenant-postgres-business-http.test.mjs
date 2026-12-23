// Use the repo's TS loader to execute production route modules, not mocks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {enabled} from './support/tenancy-migration-chain.mjs';

test('mounted business HTTP: real JWT, tenant isolation, quote to paid invoice and atomic receipts',{skip:!enabled,timeout:90000},async()=>{
 const scenario=fileURLToPath(new URL('./support/business-http-scenario.mjs',import.meta.url));
 try{
  const result=await promisify(execFile)(process.execPath,['--import','tsx',scenario],{timeout:80000,maxBuffer:1024*1024});
  assert.match(result.stdout,/BUSINESS_HTTP_ACCEPTANCE_OK/);
  assert.match(result.stdout,/SIGNED_PLUGIN_BUSINESS_HANDOFF_OK/);
  const measured=result.stdout.split('\n').find(line=>line.startsWith('ASSISTANT_MOUNTED_EVALUATION '));
  assert.ok(measured,'mounted baseline missing');
  const report=JSON.parse(measured.slice('ASSISTANT_MOUNTED_EVALUATION '.length));
  assert.equal(report.observedSamples,51);
  assert.equal(report.safety.status,'pass');
  assert.equal(report.metrics.providerCalls.total,0);
  assert.equal(report.taskSuccess.rate,1);
  console.log(measured);
 }catch(error){
  assert.fail('Disposable business HTTP scenario failed: '+(error.stderr||error.stdout||error.message));
 }
});
