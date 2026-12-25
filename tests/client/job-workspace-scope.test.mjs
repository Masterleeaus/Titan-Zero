import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const page=readFileSync(new URL('../../client/src/pages/BusinessJobsPage.tsx',import.meta.url),'utf8');
test('jobs and its native staff, visit and customer lookups isolate actor-specific data',()=>{
 assert.match(page,/\["business-jobs",companyId,actorId\]/);
 for(const key of ['business-staff','business-visits','job-customer','business-job-financial'])assert.ok(page.includes('["'+key+'",job.companyId,actorId'));
 assert.match(page,/if\(scope\)verifyScope\(scope\);\n\s*return data/);
 assert.match(page,/if\(scopeLost\)return <p role="alert">/);
 assert.match(page,/window.addEventListener\("storage",check\)/);
});
test('mounted job writes pin actor and recheck response scope; duplicate click is refused',()=>{
 assert.match(page,/apiRequest\(request.method,request.path,request.body,\{expectedCompanyId:companyId,expectedActorId:actorId,\.\.\.\(marker\?\{idempotencyKey:marker\.key\}:\{\}\)\}\)/);
 assert.match(page,/verifyScope\(scope\);\n\s*verifyJobMutationReceipt/);
 assert.match(page,/if\(writing.current\|\|mutation.isPending\|\|recovery.error\|\|\(uncertain&&op.kind!=="visit-create"\)\|\|scopeLost/);
 assert.match(page,/writing.current=true;setPreparing\(true\);[\s\S]*?prepareNativeVisit\(window.localStorage,scope,op.jobId,op.body,before\);[\s\S]*?mutation.mutate\(\{op,marker\}\)/);
 assert.match(page,/onSettled:\(\)=>\{writing.current=false;\}/);
 assert.match(page,/verifyScope\(scope\);\n\s*return verifiedCostAssessmentReceipt/);
 assert.match(page,/client.invalidateQueries\(\{queryKey:\["business-jobs",companyId\]\}\)/);
});
