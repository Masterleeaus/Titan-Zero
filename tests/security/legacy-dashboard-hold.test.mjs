import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {mountLegacyDashboardHold,isRetiredDashboardPath} from "../../server/routes/core/legacy-dashboard-hold.ts";
import {preserveNativeContactsAuth} from "../../server/plugins/team-management-adapter.ts";
const read=path=>readFileSync(new URL("../../"+path,import.meta.url),"utf8");
test("retired dashboard exact path sees original bearer, no-store and no legacy DB access",()=>{
  for(const path of ["/dashboard","/api/dashboard","/DASHBOARD/","/api/Dashboard/"])assert.equal(isRetiredDashboardPath(path),true);
  for(const path of ["/dashboard-extra","/dashboard/other","/api/admin/dashboard","/api/admin/analytics"])assert.equal(isRetiredDashboardPath(path),false);
  const adapter=preserveNativeContactsAuth((req,_res,next)=>{req.headers.authorization="Bearer parent";next();});
  const request={method:"GET",path:"/dashboard",headers:{authorization:"Bearer original"}};
  adapter(request,{},()=>{});assert.equal(request.headers.authorization,"Bearer original");
  const unrelated={method:"GET",path:"/admin/analytics",headers:{authorization:"Bearer original"}};
  adapter(unrelated,{},()=>{});assert.equal(unrelated.headers.authorization,"Bearer parent");
  const registered=[];const auth=()=>{};
  mountLegacyDashboardHold({all:(...args)=>registered.push(args)},auth);
  assert.equal(registered.length,1);
  const [path,cache,nativeOnly,authenticate,deny]=registered[0];assert.equal(path,"/api/dashboard");assert.equal(authenticate,auth);
  const headers={};let next=0,result;const res={setHeader:(k,v)=>headers[k]=v,status:s=>({json:body=>result={s,body}})};
  cache({},res,()=>next++);assert.equal(headers["Cache-Control"],"no-store");assert.equal(next,1);
  for(const key of ["teamMember","isTeamMember","adminTeamMember"]){
    nativeOnly({[key]:true},res,()=>assert.fail("parent bypass"));assert.equal(result.s,403);
  }
  nativeOnly({},res,()=>next++);assert.equal(next,2);
  deny({},res);assert.equal(result.s,410);assert.equal(result.body.code,"LEGACY_DASHBOARD_RETIRED");assert.equal(Object.hasOwn(result.body,"data"),false);
  const router=read("server/routes/analytics-report-routes.ts");
  assert.match(router,/mountLegacyDashboardHold\(router, authenticateToken\)/);assert.doesNotMatch(router,/getDashboardData\(/);
});
test("native dashboard verified pair gates all business panels and never mounts user-wide history",()=>{
 const dashboard=read("client/src/pages/Dashboard.tsx"),scope=read("client/src/hooks/useWorkspaceNavigation.ts"),cockpit=read("client/src/components/cockpit/DeskCockpit.tsx");
 assert.doesNotMatch(dashboard,/\/api\/dashboard|recentCalls|showLegacyStats|menu-create-agent|menu-flow-builder/);
 assert.match(dashboard,/useWorkspaceNavigation\("dashboard"\)/);
 assert.match(dashboard,/if \(workspace.loading\) return/);
 assert.match(dashboard,/if \(!workspace.role \|\| !workspace.companyId \|\| !workspace.actorId\) return/);
 assert.match(dashboard,/if \(demo.data\) return/);
 assert.match(dashboard,/\/api\/auth\/dashboard-mode/);
 assert.doesNotMatch(dashboard,/\/api\/demo-mode\/status/);
 assert.match(dashboard,/VerifiedDashboard key=\{workspace.companyId\+":"\+workspace.actorId\+":"\+workspace.role\}/);
 assert.match(scope,/companies.data.dashboardActorId !== actor/);
 assert.match(cockpit,/\[...DESK_MODE_KEY,scope.companyId,scope.actorId\]/);
 assert.match(cockpit,/\[...CAMPAIGN_RESPONSES_KEY,scope.companyId,scope.actorId\]/);
 assert.doesNotMatch(cockpit,/\/api\/inbox\/threads/);
});
