import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {enabled} from './support/tenancy-migration-chain.mjs';
test('mounted field day: own visits, tenant isolation, DST boundaries, read-only review',{skip:!enabled,timeout:90000},async()=>{
 const scenario=fileURLToPath(new URL('./support/field-day-http-scenario.mjs',import.meta.url));
 try{const r=await promisify(execFile)(process.execPath,['--import','tsx',scenario],{timeout:80000,maxBuffer:1024*1024});assert.match(r.stdout,/FIELD_DAY_HTTP_ACCEPTANCE_OK/);}
 catch(e){assert.fail('Disposable field day scenario failed: '+(e.stderr||e.stdout||e.message));}
});
