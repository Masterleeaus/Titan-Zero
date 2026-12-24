// Pure denial/source boundary; no HTTP listener, provider, PDF, storage or database execution.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isRetiredAnalyticsPath,mountLegacyAnalyticsHold,LEGACY_ANALYTICS_HELD_CODE} from '../../server/routes/core/legacy-analytics-hold.ts';
import {preserveNativeContactsAuth} from '../../server/plugins/team-management-adapter.ts';
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
const forbidden=()=>assert.fail('retired analytics must never invoke legacy storage or PDF');

test('retired analytics hold is exact two endpoints, original native auth and no-store before denial',()=>{
 const entries=[];
 const authenticate=(req,res,next)=>{if(req.headers.authorization!=='Bearer native')return res.status(401).json({error:'denied'});next();};
 mountLegacyAnalyticsHold({all:(...args)=>entries.push(args)},authenticate);
 assert.equal(entries.length,1);
 const [paths,nativeOnly,auth,hold]=entries[0];assert.deepEqual(paths,['/api/analytics','/api/analytics/export-pdf']);assert.equal(auth,authenticate);
 const invoke=(req)=>{let status,body;const headers={};const res={setHeader:(key,value)=>{headers[key]=value;},status(code){status=code;return this;},json(value){body=value;return this;}};
  nativeOnly(req,res,()=>auth(req,res,()=>hold(req,res,forbidden)));
  return {status,body,headers};};
 for(const method of ['GET','HEAD','POST','PATCH','DELETE']){
  const result=invoke({method,headers:{authorization:'Bearer native'}});
  assert.equal(result.status,410);assert.equal(result.body.code,LEGACY_ANALYTICS_HELD_CODE);assert.deepEqual(result.headers,{'Cache-Control':'no-store'});assert.ok(!Object.hasOwn(result.body,'data'));
 }
 assert.equal(invoke({headers:{}}).status,401);assert.equal(invoke({headers:{}}).headers['Cache-Control'],'no-store');
 for(const key of ['isTeamMember','teamMember','adminTeamMember']){const r=invoke({headers:{authorization:'Bearer native'},[key]:true});assert.equal(r.status,403);assert.equal(r.headers['Cache-Control'],'no-store');}
});

test('exact retired analytics path bypasses optional legacy parent-token adapter, not admin or nearby paths',()=>{
 let pluginCalls=0;
 const middleware=preserveNativeContactsAuth((req,_res,next)=>{pluginCalls++;req.headers.authorization='Bearer legacy-parent';next();});
 for(const path of ['/analytics','/api/analytics/','/ANALYTICS/export-pdf','/api/Analytics/Export-PDF/']){
  assert.equal(isRetiredAnalyticsPath(path),true);const req={path,method:'POST',headers:{authorization:'Bearer native'}};middleware(req,{},()=>{});assert.equal(req.headers.authorization,'Bearer native');
 }
 assert.equal(pluginCalls,0);
 for(const path of ['/api/admin/analytics','/analytics-extra','/api/analytics/report','/api/analytics/export-pdf/extra','/api/reports']){
  assert.equal(isRetiredAnalyticsPath(path),false);const req={path,method:'GET',headers:{authorization:'Bearer native'}};middleware(req,{},()=>{});assert.equal(req.headers.authorization,'Bearer legacy-parent');
 }
 assert.equal(pluginCalls,5);
});

test('native analytics page has neutral fallback only and manager-scoped canonical reports; legacy export unreachable',()=>{
 const page=read('client/src/pages/Analytics.tsx');
 assert.match(page,/useWorkspaceNavigation\(\)/);assert.match(page,/VITE_NATIVE_REPORTS_ENABLED==="true"&&workspace.manager&&!!workspace.companyId&&!!workspace.actorId/);
 assert.match(page,/if\(!enabled\)return[^\n]*Return to dashboard/);
 assert.match(page,/NativeBusinessReports key=\{workspace.companyId\+":"\+workspace.actorId\} scope=\{\{companyId:workspace.companyId,actorId:workspace.actorId\}\}/);
 assert.doesNotMatch(page,/CallAnalytics|\/api\/analytics|export-pdf|useQuery|\bfetch\(|apiRequest\(/);
 const route=read('server/routes/analytics-report-routes.ts');assert.match(route,/mountLegacyAnalyticsHold\(router, authenticateToken\)/);
 assert.doesNotMatch(route,/getUserAnalytics|PDFDocument|router\.(?:get|post)\("\/api\/analytics/);
 assert.match(route,/router.post\("\/api\/calls\/sync-recordings", authenticateHybrid/);
 assert.match(route,/router.post\("\/api\/calls\/:callId\/fetch-conversation", authenticateToken/);
 const admin=read('server/routes/admin-team-access.routes.ts');assert.match(admin,/router.get\('\/analytics', checkAdminOrTeamMember, requireAdminPermission\('settings', 'analytics_settings', 'read'\)/);
 const native=read('server/routes/core/native-reporting-routes.ts');assert.match(native,/NATIVE_REPORTS_ENABLED!=="true"/);
});
