// Internal API v1 quotes contract (#1407) on the mounted server stack against disposable PostgreSQL.
// The scenario runs under the repo's tsx loader so production route modules load unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { enabled } from './support/tenancy-migration-chain.mjs';

test('v1 quotes contract: exact answers, retries never stale, booking reissue once, owner or admin only', { skip: !enabled, timeout: 90000 }, async () => {
  const scenario = fileURLToPath(new URL('./support/api-v1-quotes-contract-scenario.mjs', import.meta.url));
  try {
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', scenario], { timeout: 80000, maxBuffer: 1024 * 1024 });
    assert.match(result.stdout, /API_V1_QUOTES_CONTRACT_OK/);
  } catch (error) { throw new Error(error.stderr || error.message, { cause: error }); }
});
