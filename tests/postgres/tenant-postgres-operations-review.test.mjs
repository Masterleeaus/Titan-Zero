import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {enabled} from './support/tenancy-migration-chain.mjs';
test('mounted operational review: manager authority, literal search, scoped exceptions and activity',{skip:!enabled,timeout:90000},async()=>{
 const scenario=fileURLToPath(new URL('./support/operations-review-http-scenario.mjs',import.meta.url));
 try{const r=await promisify(execFile)(process.execPath,['--import','tsx',scenario],{timeout:80000,maxBuffer:1024*1024});assert.match(r.stdout,/OPERATIONS_REVIEW_HTTP_ACCEPTANCE_OK/);}
 catch(e){assert.fail('Disposable operational review scenario failed: '+(e.stderr||e.stdout||e.message));}
});
