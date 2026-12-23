import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseByokChange,validByokKey } from "../../server/workforce/runtime/company-byok-key.ts";

test("BYOK input accepts only explicit revisioned actions and bounded non-whitespace keys",()=>{
  assert.deepEqual(parseByokChange({action:"store",key:"synthetic-key",expectedRevision:null}),{action:"store",key:"synthetic-key",expectedRevision:null});
  assert.deepEqual(parseByokChange({action:"enable",expectedRevision:1}),{action:"enable",expectedRevision:1});
  for(const bad of [{action:"store",key:"x",expectedRevision:0,companyId:"other"},{action:"store",key:"with whitespace",expectedRevision:1},{action:"enable",key:"x",expectedRevision:1},{action:"remove",expectedRevision:-1},{action:"enable"},Object.create(null)])assert.equal(parseByokChange(bad),null);
  for(const key of [""," x","x\n","x".repeat(4097),"x\0z"])assert.equal(validByokKey(key),false);
});
test("native Settings and runtime mount the dedicated key routes with current-session checks",()=>{
  const settings=readFileSync(new URL("../../client/src/pages/Settings.tsx",import.meta.url),"utf8");
  const editor=readFileSync(new URL("../../client/src/components/settings/CompanyByokKeySettings.tsx",import.meta.url),"utf8");
  const routes=readFileSync(new URL("../../server/routes/core/workforce-comms-routes.ts",import.meta.url),"utf8");
  assert.match(settings,/<CompanyByokKeySettings \/>/);
  assert.match(editor,/type="password"/);
  assert.match(editor,/expectedCompanyId:companyId,expectedActorId:actorId/);
  assert.match(routes,/registerCompanyByokKeyRoutes\(app, \{ pool, authenticate: authenticateToken as RequestHandler \}\)/);
});
