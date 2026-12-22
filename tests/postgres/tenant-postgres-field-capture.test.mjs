import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {enabled} from './support/tenancy-migration-chain.mjs';
test('mounted capture: original evidence, scoped visit, exact replay, reviewed commitments',{skip:!enabled,timeout:90000},async()=>{
 const scenario=fileURLToPath(new URL('./support/field-capture-http-scenario.mjs',import.meta.url));
 try{const r=await promisify(execFile)(process.execPath,['--import','tsx',scenario],{timeout:80000,maxBuffer:1024*1024});assert.match(r.stdout,/FIELD_CAPTURE_HTTP_ACCEPTANCE_OK/);}
 catch(e){assert.fail('Disposable capture scenario failed: '+(e.stderr||e.stdout||e.message));}
});
