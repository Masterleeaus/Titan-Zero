import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {enabled} from './support/tenancy-migration-chain.mjs';
test('legacy flow calendar: current native own history and no legacy writer', {skip:!enabled,timeout:90000},async()=>{
 const scenario=fileURLToPath(new URL('./support/legacy-appointment-hold-scenario.mjs',import.meta.url));
 try{const result=await promisify(execFile)(process.execPath,['--import','tsx',scenario],{timeout:80000,maxBuffer:1024*1024});assert.match(result.stdout,/LEGACY_APPOINTMENT_HOLD_HTTP_OK/);}
 catch(error){assert.fail('Disposable historical appointment scenario failed: '+(error.stderr||error.stdout||error.message));}
});
