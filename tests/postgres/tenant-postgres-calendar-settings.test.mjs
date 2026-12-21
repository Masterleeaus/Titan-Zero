// Owner calendar settings over mounted HTTP (#630, migration 0083). Uses the repo's TS loader in an isolated process,
// matching the onboarding calendar acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {enabled} from './support/tenancy-migration-chain.mjs';

test('calendar settings HTTP is owner/admin only, tenant-pinned, version-checked, and its notice reaches bookings',{skip:!enabled,timeout:90000},async()=>{
 const scenario=fileURLToPath(new URL('./support/calendar-settings-scenario.mjs',import.meta.url));
 try{
  const result=await promisify(execFile)(process.execPath,['--import','tsx',scenario],{timeout:80000,maxBuffer:1024*1024});
  assert.match(result.stdout,/CALENDAR_SETTINGS_ACCEPTANCE_OK/);
 }catch(error){
  assert.fail('Disposable calendar settings HTTP scenario failed: '+(error.stderr||error.stdout||error.message));
 }
});
