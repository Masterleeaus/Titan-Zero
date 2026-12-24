import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source=path=>readFileSync(new URL("../../"+path,import.meta.url),"utf8");
test("native inert draft UI only sends metadata and scoped reversible operations",()=>{
 const dialog=source("client/src/components/CampaignDraftDialog.tsx"),page=source("client/src/pages/Campaigns.tsx"),card=source("client/src/components/CampaignCard.tsx");
 assert.match(dialog,/\{name,type,goal:goal\|\|null\},scope/);assert.match(dialog,/scopedCampaignContactAction\(workspace,draft\)/);assert.match(dialog,/checkedWorkspaceAuthorization/);
 assert.doesNotMatch(dialog,/agentId|phoneNumberId|test-call|\/execute/);
 assert.match(page,/coreChangesHeld=\{!campaign.canManageDraft\}/);assert.match(page,/draftMetadataOnly=\{campaign.nativeMetadataDraft===true\}/);
 assert.match(page,/apiRequest\("DELETE",`\/api\/campaigns\/\$\{campaign.id\}`,undefined,scopedCampaignContactAction\(workspace,campaign\)\)/);
 assert.match(page,/apiRequest\("PATCH", `\/api\/campaigns\/\$\{campaign.id\}\/restore`,undefined,scopedCampaignContactAction\(workspace,campaign\)\)/);
 assert.match(card,/!draftMetadataOnly && \(status === "pending"/);assert.match(card,/if\(draftMetadataOnly\)\{if\(!onArchive\)/);
 const dashboard=source("client/src/pages/Dashboard.tsx");assert.match(dashboard,/canCreateDraft=workspace.manager/);assert.match(dashboard,/canCreateDraft && <DropdownMenu>/);assert.match(dashboard,/menu-create-campaign/);assert.doesNotMatch(dashboard,/menu-create-agent|menu-flow-builder/);assert.match(dashboard,/if \(demo.data\) return/);assert.match(dashboard,/createDialogOpen&&canCreateDraft&&<CampaignDraftDialog/);assert.doesNotMatch(dashboard,/CreateCampaignDialog/);
 const guard=source("server/routes/native-campaign-core-guard.ts").split("export function nativeDraftOperation")[1];assert.match(guard,/createNativeCampaignDraft/);assert.match(guard,/changeNativeCampaignDraft/);assert.doesNotMatch(guard,/next\(/);
 const mutation=source("server/modules/campaigns/native-campaign-draft-write.ts");assert.match(mutation,/FOR NO KEY UPDATE/);assert.match(mutation,/deletedAt:new Date\(\)/);assert.doesNotMatch(mutation,/\.delete\(campaigns\)|campaignExecutor|triggerEvent/);
});
