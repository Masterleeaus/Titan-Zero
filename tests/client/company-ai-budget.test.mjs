import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkedBudget, checkedBudgetSave, formatBudgetAud, parseBudgetInputs, checkedMonthlyAiUsage, monthlyAiRemaining, formatAccountedAud } from "../../client/src/lib/company-ai-budget.ts";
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
 assert.equal(checkedBudget({companyId:"a",actorId:"owner-a",budget:null},"a","owner-a"),null);
 assert.deepEqual(checkedBudget({companyId:"a",actorId:"owner-a",budget:{companyMonthlyAudMicros:5,revision:1}},"a","owner-a"),{companyMonthlyTokens:undefined,companyMonthlyAudMicros:5,revision:1});
 for(const data of [{companyId:"b",actorId:"owner-a",budget:null},{companyId:"a",actorId:"owner-a",budget:{revision:1}},{companyId:"a",actorId:"owner-a",budget:{companyMonthlyTokens:0,revision:1}},{companyId:"a",actorId:"owner-a",budget:{companyMonthlyTokens:5,revision:0}}]){
  assert.throws(()=>checkedBudget(data,"a","owner-a"));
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

test("exact save receipt proves owner, company, normalized caps and incremented revision",()=>{
 const change={companyMonthlyTokens:12,companyMonthlyAudMicros:null,expectedRevision:2};
 const receipt={companyId:"a",actorId:"owner-a",budget:{companyMonthlyTokens:12,revision:3}};
 assert.deepEqual(checkedBudgetSave(receipt,"a","owner-a",change),{companyMonthlyTokens:12,companyMonthlyAudMicros:undefined,revision:3});
 for(const mismatch of [
  {...receipt,actorId:"other-owner"}, {...receipt,companyId:"b"}, {...receipt,budget:null},
  {...receipt,budget:{companyMonthlyTokens:12,revision:2}},
  {...receipt,budget:{companyMonthlyTokens:12,revision:4}},
  {...receipt,budget:{companyMonthlyTokens:13,revision:3}},
  {...receipt,budget:{companyMonthlyTokens:12,companyMonthlyAudMicros:1,revision:3}},
 ]) assert.throws(()=>checkedBudgetSave(mismatch,"a","owner-a",change));
 const editor=readFileSync(new URL("../../client/src/components/settings/CompanyAiBudgetSettings.tsx",import.meta.url),"utf8");
 assert.match(editor,/useQueryClient\(\)/);
 assert.match(editor,/setUncertain\(true\);\s*await query\.refetch\(\)/);
 assert.match(editor,/disabled=\{disabled \|\| reviewRequired\}/);
});

test("monthly usage is scoped, exact and never reports remaining AUD with unresolved currencies",()=>{
 const data={companyId:"a",actorId:"owner-a",day:"2026-12-23",budget:{companyMonthlyTokens:100,companyMonthlyAudMicros:1000,revision:1},accountedTokens:"70",accountedAudMicros:"125",unknownCurrencyAttempts:"1",unobservedAttempts:"2",pendingAttempts:"1"};
 const usage=checkedMonthlyAiUsage(data,"a","owner-a");
 assert.equal(monthlyAiRemaining(usage.budget.companyMonthlyTokens,usage.accountedTokens),30n);
 assert.equal(monthlyAiRemaining(1000,"125",true),null);
 assert.equal(monthlyAiRemaining(1000,"125"),875n);
 assert.equal(monthlyAiRemaining(100,"101"),0n);
 assert.equal(monthlyAiRemaining(undefined,"0"),null);
 assert.equal(formatAccountedAud("0"),"0.000000");
 assert.equal(formatAccountedAud("9007199254740993"),"9007199254.740993");
 for(const bad of [{...data,companyId:"b"},{...data,actorId:"foreign"},{...data,day:"2026-02-30"},{...data,accountedTokens:70},{...data,accountedAudMicros:"-1"},{...data,pendingAttempts:"3"}])
  assert.throws(()=>checkedMonthlyAiUsage(bad,"a","owner-a"));
});

test("monthly ledger uses the canonical UUID lock and explains unavailable hosted admission without a cap",()=>{
 const store=readFileSync(new URL("../../server/workforce/runtime/company-ai-budget.ts",import.meta.url),"utf8");
 const editor=readFileSync(new URL("../../client/src/components/settings/CompanyAiBudgetSettings.tsx",import.meta.url),"utf8");
 assert.match(store,/hashtextextended\(\$1::uuid::text,710\)/);
 assert.match(editor,/Owner budget required\. Hosted workforce model requests are unavailable/);
 assert.match(editor,/!usage\.budget\?"Budget required"/);
});
