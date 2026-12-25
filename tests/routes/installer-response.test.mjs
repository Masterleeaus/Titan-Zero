import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseInstallerChecks, parseInstallerSuccess } from "../../client/src/lib/installer-response.ts";
import { isSupportedInstallRuntime } from "../../server/routes/installer-guard.ts";

const checks=[
  {name:"Node.js Version",status:"success",message:"Node supported"},
  {name:"Database Connection",status:"success",message:"Connected"},
  {name:"Environment Variables",status:"success",message:"Configured"},
  {name:"API Keys",status:"warning",message:"Configure later"},
];
const valid={canInstall:true,checks};
test("system-check projection preserves valid warning and denial information and rejects unsafe/incomplete envelopes",()=>{
  assert.deepEqual(parseInstallerChecks(valid),valid);
  const denied={canInstall:false,checks:checks.map((c,i)=>i===1?{...c,status:"error"}:c)};
  assert.deepEqual(parseInstallerChecks(denied),denied);
  for(const bad of [null,[],{}, {canInstall:"false",checks},{canInstall:true,checks:null},
    {canInstall:true,checks:[]},{canInstall:true,checks:checks.slice(1)},
    {canInstall:true,checks:[...checks,null]},{canInstall:true,checks:[...checks,checks[0]]},
    {canInstall:true,checks:checks.map((c,i)=>i===1?{...c,name:123}:c)},
    {canInstall:true,checks:checks.map((c,i)=>i===1?{...c,message:{bad:true}}:c)},
    {canInstall:true,checks:checks.map((c,i)=>i===1?{...c,status:"error"}:c)},
    {canInstall:true,checks:checks.map((c,i)=>i===1?{...c,status:"warning"}:c)},
    {canInstall:false,checks}]) assert.equal(parseInstallerChecks(bad),null);
});
test("confirmed setup result is projected to safe admin identity without extras",()=>{
  const valid={success:true,message:"Installed",admin:{email:"owner@example.test",id:"synthetic-uuid"}};
  assert.deepEqual(parseInstallerSuccess({...valid,admin:{...valid.admin,password:"synthetic"},seeds:{}}),valid);
  for(const bad of [null,[],{}, {...valid,success:"true"},{...valid,success:false},{...valid,message:null},
    {...valid,admin:null},{...valid,admin:{...valid.admin,email:{bad:true}}},
    {...valid,admin:{...valid.admin,email:"not-email"}},{...valid,admin:{...valid.admin,id:" "}},
    {...valid,admin:{...valid.admin,id:23}}]) assert.equal(parseInstallerSuccess(bad),null);
});
test("installer runtime matches supported direct Node major and minimum",()=>{
  for(const v of ["v22.13.0","22.13.1","v22.22.0"])assert.equal(isSupportedInstallRuntime(v),true);
  for(const v of ["v18.20.0","20.20.2","v22.12.9","22.0.0","23.0.0","24.1.0","22.013.0","22.13","v22.13.0-beta","v22.999999999999999999999.0",null])assert.equal(isSupportedInstallRuntime(v),false);
});
test("preflight and POST use supported runtime check; token guard remains before runtime and all writes",()=>{
  const source=readFileSync(new URL("../../server/routes/public-routes.ts",import.meta.url),"utf8");
  const checks=source.split('router.get("/api/installer/check"')[1].split('router.post("/api/installer/install"')[0];
  assert.match(checks,/isSupportedInstallRuntime\(nodeVersion\)/);
  assert.match(checks,/supportedRuntime \? "success" : "error"/);
  assert.doesNotMatch(checks,/Required: 18\+/);
  const install=source.split('router.post("/api/installer/install"')[1];
  assert.ok(install.indexOf("checkInstallAllowed(")<install.indexOf("isSupportedInstallRuntime(process.version)"));
  assert.ok(install.indexOf("isSupportedInstallRuntime(process.version)")<install.indexOf("loadCredentialKey()"));
  assert.ok(install.indexOf("loadCredentialKey()")<install.indexOf("db.transaction"));
});
