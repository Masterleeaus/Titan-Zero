import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = path => readFileSync(new URL("../../"+path,import.meta.url),"utf8");
test("exact job read uses existing owner/admin tenant boundary and parameterized lookup",()=>{
 const routes=read("server/routes/core/business-workflow-routes.ts");
 assert.match(routes,/const jobId = z\.object\(\{jobId:uuid\}\)\.strict\(\)/);
 assert.match(routes,/register\("get","\/jobs\/:jobId",req=>\(\{\.\.\.checked\(jobId,req\.params\),\.\.\.checked\(empty,req\.query\)\}\),\s*async\(c,co,i\)=>\(await c\.query\('SELECT '\+jobColumns\+' FROM work_orders WHERE company_id=\$1 AND id=\$2',\[co,i\.jobId\]\)\)\.rows\[0\]\?\?null\);/);
 assert.match(routes,/withTenant\(pool,companyId,work\)/);
 assert.match(routes,/authenticateToken as RequestHandler,handler as RequestHandler/);
 const handler=read("server/modules/business/business-http.mjs");
 assert.match(handler,/role!=='owner'&&role!=='admin'/);
 assert.match(handler,/data==null.*404/);
});
test("job workspace resolves selected record independently of recent list and gates actions",()=>{
 const page=read("client/src/pages/BusinessJobsPage.tsx");
 assert.match(page,/verifiedJobDetail\(\(await read<\{data:unknown\}>\(jobDetailPath\(selected!\),scope\)\)\.data,companyId,selected!\)/);
 assert.match(page,/queryKey:\[\.\.\.key,"detail",selected\]/);
 assert.match(page,/!job\|\|job\.id!==op\.jobId\|\|detail\.isFetching/);
 assert.match(page,/const job=detail\.isSuccess&&detail\.isFetchedAfterMount\?detail\.data:undefined/);
 assert.match(page,/<JobDetails key=\{job\.id\} job=\{job\} actorId=\{actorId\} busy=\{preparing\|\|mutation\.isPending\|\|list\.isFetching\|\|detail\.isFetching\}/);
 assert.match(page,/if\(scopeLost\)return[\s\S]*?verifyScope\(scope\)[\s\S]*?<JobDetails/);
 assert.match(page,/Exact job reference/);
 assert.match(page,/invalidateQueries\(\{queryKey:\["business-jobs",companyId\]\}\)/);
 assert.doesNotMatch(page,/list\.data\.find\(j=>j\.id===selected\)/);
});
