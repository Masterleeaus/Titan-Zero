import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {enabled} from './support/tenancy-migration-chain.mjs';
test('mounted site history: native JWT, tenant boundary, evidence replay, issue lifecycle and audit',{skip:!enabled,timeout:90000},async()=>{
 const scenario=fileURLToPath(new URL('./support/site-history-http-scenario.mjs',import.meta.url));
 try{const result=await promisify(execFile)(process.execPath,['--import','tsx',scenario],{timeout:80000,maxBuffer:1024*1024});assert.match(result.stdout,/SITE_HISTORY_HTTP_ACCEPTANCE_OK/);}
 catch(error){assert.fail('Disposable site history scenario failed: '+(error.stderr||error.stdout||error.message));}
});
