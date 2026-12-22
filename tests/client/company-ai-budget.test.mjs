import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkedBudget, formatBudgetAud, parseBudgetInputs } from "../../client/src/lib/company-ai-budget.ts";
import { availableSettingsTab } from "../../client/src/lib/settings-tab.ts";

test("integer AUD micros round trip without floating point rounding or a fabricated cap",()=>{
 assert.deepEqual(parseBudgetInputs("100","30.000001"),{companyMonthlyTokens:100,companyMonthlyAudMicros:30000001});
 assert.equal(parseBudgetInputs("","0.000001").companyMonthlyAudMicros,1);
 assert.equal(parseBudgetInputs("3","").companyMonthlyAudMicros,null);
 assert.equal(formatBudgetAud(Number.MAX_SAFE_INTEGER),"9007199254.740991");
 assert.equal(parseBudgetInputs("",formatBudgetAud(Number.MAX_SAFE_INTEGER)).companyMonthlyAudMicros,Number.MAX_SAFE_INTEGER);
 for(const inputs of [["",""],["1.5",""],["-1",""],["","0"],["","1e3"],["","0.0000001"],["","9007199254.740992"],["9007199254740992",""]]){
  assert.throws(()=>parseBudgetInputs(...inputs));
 }
});
test("response requires exact company identity and an explicit valid cap and revision",()=>{
 assert.equal(checkedBudget({companyId:"a",budget:null},"a"),null);
 assert.deepEqual(checkedBudget({companyId:"a",budget:{companyMonthlyAudMicros:5,revision:1}},"a"),{companyMonthlyTokens:undefined,companyMonthlyAudMicros:5,revision:1});
 for(const data of [{companyId:"b",budget:null},{companyId:"a",budget:{revision:1}},{companyId:"a",budget:{companyMonthlyTokens:0,revision:1}},{companyId:"a",budget:{companyMonthlyTokens:5,revision:0}}]){
  assert.throws(()=>checkedBudget(data,"a"));
 }
});
test("native settings deep link mounts budget editor and scopes its requests to both identities",()=>{
 assert.equal(availableSettingsTab("ai-budget",{developer:false,frontDesk:false,pluginTabs:[]}),"ai-budget");
 const settings=readFileSync(new URL("../../client/src/pages/Settings.tsx",import.meta.url),"utf8");
 const editor=readFileSync(new URL("../../client/src/components/settings/CompanyAiBudgetSettings.tsx",import.meta.url),"utf8");
 assert.match(settings,/<TabsContent value="ai-budget"[\s\S]*?<CompanyAiBudgetSettings \/>/);
 assert.match(editor,/active\?\.role !== "owner"/);
 assert.match(editor,/key=\{`\$\{active\.id\}:\$\{actorId\}`\}/);
 assert.match(editor,/expectedCompanyId: companyId, expectedActorId: actorId/);
 assert.match(editor,/expectedRevision: draft\.revision/);
});
