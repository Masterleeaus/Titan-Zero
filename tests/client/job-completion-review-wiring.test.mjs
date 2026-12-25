import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
const panel=read('client/src/components/business/JobCompletionReviewPanel.tsx');
const page=read('client/src/pages/BusinessJobsPage.tsx');

test('job and visit mutations refresh the actual company and actor scoped review query on both success and uncertain failure',()=>{
  assert.match(page,/client\.invalidateQueries\(\{queryKey:\["business-job-completion-review",companyId,actorId\]\}\)/);
  const success=page.slice(page.indexOf("onSuccess:async()=>{try{await refresh();}"),page.indexOf("onError:async(_error,{marker})"));
  const failure=page.slice(page.indexOf("onError:async(_error,{marker})"),page.indexOf("onSettled:()=>{writing.current=false;}"));
  assert.match(success,/await refresh\(\)/);
  assert.match(failure,/setRecovery\(/);
  assert.match(failure,/await refresh\(\)/);
  assert.match(panel,/queryKey:\["business-job-completion-review",companyId,actorId,jobId\]/);
});
test('review changes invalidate the shared manual-task settings and other job previews',()=>{
  assert.match(panel,/onSettled:async\(\)=>\{\s*await Promise\.all/);
  assert.match(panel,/invalidateQueries\(\{queryKey:\["job-completion-settings",companyId,actorId\]\}\)/);
  assert.match(panel,/invalidateQueries\(\{queryKey:\["business-job-completion-review",companyId,actorId\]\}\)/);
  assert.match(panel,/confirmation\.revision!==data\.revision\|\|confirmation\.planKey!==data\.planKey\)\)setConfirmation\(null\)/);
});
test('review requests and responses check current session; stale scope cannot render cached data',()=>{
  assert.match(panel,/function verify\(\)\{checkedWorkspaceAuthorization\(AuthStorage\.getAuthHeader\(\),companyId,actorId\);\}/);
  assert.match(panel,/function checked\(raw:unknown\):Review\{\s*verify\(\)/);
  assert.match(panel,/queryFn:async\(\)=>\{verify\(\);return checked/);
  assert.match(panel,/confirmed:true\}\)=>\{verify\(\);return checked/);
  assert.match(panel,/const data=!lost&&query\.isSuccess&&query\.isFetchedAfterMount/);
  assert.match(panel,/window\.addEventListener\("storage",check\)/);
});
