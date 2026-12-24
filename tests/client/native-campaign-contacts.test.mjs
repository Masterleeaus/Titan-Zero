import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source=path=>readFileSync(new URL("../../"+path,import.meta.url),"utf8");
test("campaign contact reads and uploads use native actor scope, not legacy broad access",()=>{
  const route=source("server/routes/campaign-contacts-routes.ts");
  const bounded=route.slice(route.indexOf("router.get"),route.indexOf("// Get campaign calls"));
  assert.match(bounded,/contacts", authenticateToken/);
  assert.match(bounded,/contacts\/upload", authenticateToken, noStore, scopedUploadAccess, checkedCsvUpload/);
  assert.doesNotMatch(bounded,/authenticateHybrid|canAccessCampaign|getCampaignContacts\(|createContactsForCampaign\(/);
  const page=source("client/src/pages/CampaignDetail.tsx");
  assert.match(page,/queryKey: \[`\/api\/campaigns\/\$\{id\}\/contacts`,workspace.companyId,workspace.actorId\]/);
  assert.match(page,/expectedCompanyId:workspace.companyId,expectedActorId:workspace.actorId/);
  assert.match(page,/campaignMatchesWorkspace\(workspace,campaign\)/);
  for(const dialog of ["CampaignDetailsDialog","CreateCampaignDialog","EditCampaignDialog"]){
    const view=source("client/src/components/"+dialog+".tsx");
    assert.match(view,/scopedCampaignContactAction/);
    assert.match(view,/uploadScopedCampaignContacts/);
    assert.doesNotMatch(view,/AuthStorage.getAuthHeader/);
  }
  const helper=source("client/src/lib/scoped-campaign-contacts.ts");
  assert.match(helper,/campaign.companyId!==scope.expectedCompanyId/);
  assert.match(helper,/checkedWorkspaceAuthorization/);
  assert.match(helper,/failure\?\.error/);
});
