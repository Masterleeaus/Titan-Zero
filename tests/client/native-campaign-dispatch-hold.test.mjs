import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source=path=>readFileSync(new URL("../../"+path,import.meta.url),"utf8");
test("provider actions are terminally held and cancellation does not imply a real stop",()=>{
 const core=source("server/routes/campaign-execution-routes.ts"),batch=source("server/routes/campaign-contacts-routes.ts");
 for(const action of ["validate","execute","cancel","retry","stop","pause","resume","test-call"])assert.ok(core.includes(`authenticateToken, holdNativeCampaignProviderAction("${action}")`));
 for(const action of ["batch/cancel","batch/retry"])assert.ok(batch.includes(`authenticateToken, holdNativeCampaignProviderAction("${action}")`));
 const hold=source("server/routes/native-campaign-dispatch-hold.ts");assert.match(hold,/readNativeCampaignDetail\(nativeCampaignHistoryScope/);assert.match(hold,/externalActionTaken:false/);assert.match(hold,/No provider stop request was sent/);assert.doesNotMatch(hold,/next\(|campaignExecutor|triggerEvent/);
 const detail=source("client/src/pages/CampaignDetail.tsx"),card=source("client/src/components/CampaignCard.tsx"),dialog=source("client/src/components/CampaignDetailsDialog.tsx");
 assert.match(detail,/No stop request is sent by this screen/);assert.match(detail,/disabled title="Provider stop is unavailable/);assert.match(card,/disabled title="Provider activation is temporarily unavailable/);assert.match(dialog,/disabled title="Provider test calls are temporarily unavailable/);
});
