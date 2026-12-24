import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source=path=>readFileSync(new URL("../../"+path,import.meta.url),"utf8");
test("legacy contacts page and dashboard retain scoped manager reads without old export or deletion",()=>{
  const page=source("client/src/pages/AllContacts.tsx"),dashboard=source("client/src/pages/Dashboard.tsx");
  assert.match(page,/if \(!workspace.manager\)/);
  assert.match(page,/\["legacy-contacts",companyId,actorId\]/);
  assert.match(page,/expectedCompanyId:companyId,expectedActorId:actorId/);
  assert.match(page,/directory.isError/);
  assert.doesNotMatch(page,/exportToCSV|button-delete-contact|deleteMutation|apiRequest\("DELETE"/);
  assert.match(dashboard,/\["legacy-contacts",workspace.companyId,workspace.actorId\]/);
  assert.match(dashboard,/enabled: workspace.manager/);
  assert.match(dashboard,/expectedCompanyId:workspace.companyId,expectedActorId:workspace.actorId/);
});
