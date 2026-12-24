// Use the repo's TS loader to execute production route modules, not mocks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {enabled} from './support/tenancy-migration-chain.mjs';

test('mounted API v1 invoices and payments: roles, two businesses, receipts with Idempotency-Key, owner reversal, company receipts list and audit',{skip:!enabled,timeout:90000},async()=>{
 const scenario=fileURLToPath(new URL('./support/api-v1-invoices-scenario.mjs',import.meta.url));
 try{
  const result=await promisify(execFile)(process.execPath,['--import','tsx',scenario],{timeout:80000,maxBuffer:1024*1024});
  assert.match(result.stdout,/API_V1_INVOICES_ACCEPTANCE_OK/);
 }catch(error){
  assert.fail('Disposable API v1 invoices scenario failed: '+(error.stderr||error.stdout||error.message));
 }
});
