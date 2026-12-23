import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { enabled } from './support/tenancy-migration-chain.mjs';
test('real PostgreSQL recurring booking owner routes deny revoked and foreign membership and preserve exact replay', {skip:!enabled}, async()=>{
 const scenario=fileURLToPath(new URL('./support/booking-series-routes-scenario.mjs',import.meta.url));
 try {
  const result=await promisify(execFile)(process.execPath,['--import','tsx',scenario],{timeout:80000,maxBuffer:1024*1024});
  assert.match(result.stdout,/BOOKING_SERIES_HTTP_ACCEPTANCE_OK/);
 }catch(error){throw new Error(error.stderr||error.message,{cause:error});}
});
