import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source=path=>readFileSync(new URL("../../"+path,import.meta.url),"utf8");
test("campaign history and export use scoped native actor requests and no unscoped call-detail links",()=>{
  const page=source("client/src/pages/CampaignDetail.tsx");
  assert.match(page,/queryKey:\s*\[\x60\/api\/campaigns\/\$\{id\}\/calls\x60,workspace.companyId,workspace.actorId\]/);
  assert.match(page,/scopedCampaignContactAction\(workspace,campaign\)/);
  assert.match(page,/historyAvailable=canReadContacts&&historyQuery.isSuccess&&!historyQuery.isFetching/);
  assert.match(page,/checkedWorkspaceAuthorization\(AuthStorage.getAuthHeader\(\),scope.expectedCompanyId,scope.expectedActorId\)/);
  assert.match(page,/Raw transcripts, summaries and recording URLs are not included/);
  assert.doesNotMatch(page,/setLocation\(\x60\/app\/calls\//);
  const routes=source("server/routes/campaign-contacts-routes.ts");
  const history=routes.slice(routes.indexOf("// Read-only native history"),routes.indexOf("// Get campaign batch job"));
  assert.match(history,/authenticateToken/);assert.doesNotMatch(history,/authenticateHybrid|canAccessCampaign|getCampaignCalls\(/);
  const core=source("server/routes/campaign-core-routes.ts");
  const exp=core.slice(core.indexOf("// Scoped, read-only campaign summary export"),core.indexOf("// Update campaign"));
  assert.match(exp,/exportNativeCampaignHistory/);assert.match(exp,/authenticateToken/);assert.doesNotMatch(exp,/escapeCSV|getContact\(|getCampaignCalls\(/);
});
