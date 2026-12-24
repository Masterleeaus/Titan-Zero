import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source=path=>readFileSync(new URL("../../"+path,import.meta.url),"utf8");
test("native campaign list/detail consumers use company and actor query scope, no stale rows or provider batch fetch",()=>{
  const list=source("client/src/pages/Campaigns.tsx"),detail=source("client/src/pages/CampaignDetail.tsx"),webhooks=source("client/src/pages/WebhookConfigPage.tsx");
  for(const content of [list,detail,webhooks]){assert.match(content,/fetchNativeCampaignMetadata/);assert.match(content,/workspace.companyId,workspace.actorId/);assert.match(content,/isSuccess&&!\w+Query.isFetching/);}
  assert.match(list,/coreChangesHeld/);assert.match(list,/CampaignDraftDialog/);
  assert.match(list,/disabled=\{!campaign.canManageDraft/);
  assert.match(detail,/\/batch\/held[^\n]+\n\s*enabled:false/);
  const helper=source("client/src/lib/native-campaign-read.ts");assert.match(helper,/checkedWorkspaceAuthorization/);assert.match(helper,/campaignMatchesWorkspace/);
  const routes=source("server/routes/campaign-core-routes.ts");for(const action of ["create","edit","archive","restore"])assert.match(routes,new RegExp(`authenticateToken, nativeDraftOperation\\("${action}"\\)`));
  const guard=source("server/routes/native-campaign-core-guard.ts");assert.match(guard,/res.status\(503\)/);assert.doesNotMatch(guard,/next\(/);
});
