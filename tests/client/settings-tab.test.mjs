import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { availableSettingsTab, settingsTabFromSearch, settingsTabUrl } from "../../client/src/lib/settings-tab.ts";

const path = "https://workspace.example/app/settings";
test("a Smart Tasks selection survives a fresh Settings load", () => {
  const selected = new URL(settingsTabUrl(path, "smart-tasks"));
  assert.equal(settingsTabFromSearch(selected.search), "smart-tasks");
  assert.equal(settingsTabFromSearch(""), "profile");
});
test("switching tabs replaces the tab parameter without dropping query or hash", () => {
  const selected = new URL(settingsTabUrl(path + "?from=jobs&tab=smart-tasks#content", "profile"));
  assert.equal(selected.pathname, "/app/settings");
  assert.deepEqual(selected.searchParams.getAll("tab"), ["profile"]);
  assert.equal(selected.searchParams.get("from"), "jobs");
  assert.equal(selected.hash, "#content");
});
test("the Settings tab control replaces the current history entry and keeps its state", () => {
  const source = readFileSync(new URL("../../client/src/pages/Settings.tsx", import.meta.url), "utf8");
  assert.match(source, /useState\(\(\) => settingsTabFromSearch\(window\.location\.search\)\)/);
  assert.match(source, /<Tabs value=\{activeTab\} onValueChange=\{selectSettingsTab\}/);
  assert.match(source, /history\.replaceState\(window\.history\.state, "", settingsTabUrl\(window\.location\.href, tab\)\)/);
});

test("unknown or unavailable tabs fall back to profile", () => {
  const options = { developer: false, frontDesk: false, pluginTabs: [] };
  for (const tab of ["unknown", "developer", "front-desk", "notifications"]) {
    assert.equal(availableSettingsTab(tab, options), "profile");
  }
  assert.equal(availableSettingsTab("smart-tasks", options), "smart-tasks");
});
test("authorized and dynamically registered tabs retain their deep links", () => {
  const options = { developer: true, frontDesk: true, pluginTabs: ["custom-plugin"] };
  for (const tab of ["developer", "front-desk", "custom-plugin", "profile", "kyc", "addresses", "team", "account"]) {
    assert.equal(availableSettingsTab(tab, options), tab);
  }
  assert.equal(availableSettingsTab("custom-plugin", { ...options, pluginTabs: [] }), "profile");
  assert.equal(availableSettingsTab("developer", { ...options, developer: false, pluginTabs: ["developer"] }), "profile");
});
test("Settings uses the available tab and mounts Developer content only when enabled", () => {
  const source = readFileSync(new URL("../../client/src/pages/Settings.tsx", import.meta.url), "utf8");
  assert.match(source, /const activeTab = availableSettingsTab\(requestedTab,/);
  assert.match(source, /\{isRestApiPluginEnabled && \(\s*<TabsContent value="developer"/);
});

test('Front Desk Settings uses active company owner/admin scope, not platform role',()=>{
  const source = readFileSync(new URL('../../client/src/pages/Settings.tsx', import.meta.url), 'utf8');
  assert.match(source, /const frontDeskScope = useRosterScope\(\)/);
  assert.match(source, /const canManageFrontDesk = frontDeskScope\.valid;/);
  assert.match(source, /frontDesk: canManageFrontDesk/);
  assert.match(source, /\{canManageFrontDesk && \(\s*<TabsTrigger value="front-desk"/);
  assert.match(source, /\{canManageFrontDesk && \(\s*<TabsContent value="front-desk"/);
});
