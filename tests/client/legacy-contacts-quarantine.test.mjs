import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source=path=>readFileSync(new URL("../../"+path,import.meta.url),"utf8");
test("legacy contacts page retains scoped manager history; dashboard never fetches retired contacts or calling data",()=>{
  const page=source("client/src/pages/AllContacts.tsx"),dashboard=source("client/src/pages/Dashboard.tsx");
  assert.match(page,/if \(!workspace.manager\)/);
  assert.match(page,/\["legacy-contacts",companyId,actorId\]/);
  assert.match(page,/expectedCompanyId:companyId,expectedActorId:actorId/);
  assert.match(page,/directory.isError/);
  assert.doesNotMatch(page,/exportToCSV|button-delete-contact|deleteMutation|apiRequest\("DELETE"/);
  assert.doesNotMatch(dashboard,/legacy-contacts|contacts\/deduplicated|\/api\/dashboard|showLegacyStats|recentCalls/);
  assert.match(dashboard,/workspace\.role.*workspace\.companyId.*workspace\.actorId/);
});
