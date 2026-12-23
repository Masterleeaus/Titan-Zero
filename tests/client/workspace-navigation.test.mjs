import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { WORKSPACE_FEATURES, WORKSPACES, groupWorkspaceFeatures, workspaceRole, workspaceFeatures, workspaceFeatureActive } from "../../client/src/lib/workspace-navigation.ts";

const ids = (role, offline = false) => workspaceFeatures(role, offline).map(feature => feature.id);
test("registry: owner and administrator share the complete core navigation", () => {
  const expected = ["home", "customers", "bookings", "quotes", "jobs", "invoices", "services", "my-visits", "intelligence", "smart-tasks", "team", "workforce"];
  assert.deepEqual(ids("owner"), expected);
  assert.deepEqual(ids("admin"), expected);
});
test("registry: members retain only mounted business membership features", () => {
  assert.deepEqual(ids("member"), ["home", "customers", "my-visits", "intelligence"]);
  assert.deepEqual(ids("member", true), ["home", "customers", "my-visits", "offline-visits", "intelligence"]);
});
test("registry: unknown or stale role exposes no company-specific feature", () => {
  for (const role of [null, undefined, "super_admin", "OWNER", {}, 1]) {
    assert.equal(workspaceRole(role), null);
    assert.deepEqual(ids(role, true), ["home"]);
  }
});
test("registry: offline feature is opt-in and never exposes other manager tools", () => {
  assert.equal(ids("owner", true).filter(id => id === "offline-visits").length, 1);
  assert.ok(!ids("owner").includes("offline-visits"));
  assert.ok(!ids("member", true).includes("smart-tasks"));
});
test("registry: feature ids and destinations are unique", () => {
  assert.equal(new Set(WORKSPACE_FEATURES.map(feature => feature.id)).size, WORKSPACE_FEATURES.length);
  assert.equal(new Set(WORKSPACE_FEATURES.map(feature => feature.href)).size, WORKSPACE_FEATURES.length);
});
test("registry: only the selected settings tab is active", () => {
  const smart = "/app/settings?tab=smart-tasks", team = "/app/settings?tab=team";
  assert.equal(workspaceFeatureActive(smart, "/app/settings", "tab=smart-tasks"), true);
  assert.equal(workspaceFeatureActive(team, "/app/settings", "?tab=smart-tasks"), false);
  assert.equal(workspaceFeatureActive(team, "/app/settings", "?tab=team&from=home"), true);
  assert.equal(workspaceFeatureActive(smart, "/app/settings", ""), false);
});
test("registry: home alias and workforce subpages have correct active states", () => {
  assert.equal(workspaceFeatureActive("/app", "/app/dashboard", ""), true);
  assert.equal(workspaceFeatureActive("/app", "/app/jobs", ""), false);
  assert.equal(workspaceFeatureActive("/app/workforce/roster", "/app/workforce/tasks", ""), true);
  assert.equal(workspaceFeatureActive("/app/workforce/roster", "/app/agents", ""), false);
});
test("registry: owner and administrator home shortcuts link the mounted core business pages", () => {
  for (const role of ["owner", "admin"]) {
    const hrefs = workspaceFeatures(role, false).filter(feature => feature.shortcut).map(feature => feature.href);
    for (const href of ["/app/contacts", "/app/services", "/app/quotes", "/app/jobs", "/app/bookings", "/app/invoices"]) {
      assert.ok(hrefs.includes(href), role + " home shortcut missing " + href);
    }
  }
});
test("registry: dashboard shortcuts are a subset of visible sidebar features", () => {
  for (const role of ["owner", "admin", "member", null]) {
    const visible = workspaceFeatures(role, false);
    const shortcuts = visible.filter(feature => feature.shortcut).map(feature => feature.id);
    assert.ok(shortcuts.every(id => visible.some(feature => feature.id === id)));
    if (role === "member") assert.deepEqual(shortcuts, ["customers", "my-visits", "intelligence"]);
  }
});
test("mounted source: registry destinations resolve in native router and settings", () => {
  const app = readFileSync(new URL("../../client/src/App.tsx", import.meta.url), "utf8");
  const router = app.slice(app.indexOf("function UserRouter()"), app.indexOf("function TeamMemberRouter()"));
  assert.ok(router.length > 0);
  const settings = readFileSync(new URL("../../client/src/pages/Settings.tsx", import.meta.url), "utf8");
  for (const feature of WORKSPACE_FEATURES) {
    const [path, query] = feature.href.split("?");
    assert.ok(router.includes('path="' + path + '"'), feature.id + " route must exist");
    if (query) assert.ok(settings.includes('value="' + new URLSearchParams(query).get("tab") + '"'), feature.id + " tab must exist");
  }
  const sidebar = readFileSync(new URL("../../client/src/components/app-sidebar.tsx", import.meta.url), "utf8");
  const dashboard = readFileSync(new URL("../../client/src/pages/Dashboard.tsx", import.meta.url), "utf8");
  assert.match(sidebar, /groupWorkspaceFeatures\(workspace\.features\)/);
  assert.match(dashboard, /workspace\.features\.filter/);
  assert.match(settings, /useEffect\(\(\) => setRequestedTab\(settingsTabFromSearch\(search\)\), \[search\]\)/);
});

test("six workspaces: every feature belongs to one, in the Command design's order (#1098)", () => {
  assert.deepEqual(WORKSPACES.map(w => w.label), ["Command", "Customers", "Sales", "Operations", "Finance", "Intelligence"]);
  const known = new Set(WORKSPACES.map(w => w.id));
  for (const feature of [...WORKSPACE_FEATURES, ...workspaceFeatures("owner", true, true)]) assert.ok(known.has(feature.workspace), feature.id);
  assert.equal(WORKSPACE_FEATURES.find(f => f.id === "home").label, "Command");
});
test("six workspaces: grouping keeps each role's features and access unchanged", () => {
  for (const [role, offline] of [["owner", false], ["admin", true], ["member", true], [null, false]]) {
    const features = workspaceFeatures(role, offline);
    const grouped = groupWorkspaceFeatures(features);
    assert.deepEqual(grouped.flatMap(g => g.features.map(f => f.id)).sort(), features.map(f => f.id).sort(), String(role));
    assert.ok(grouped.every(g => g.features.length > 0), "no empty workspace heading");
  }
  assert.deepEqual(groupWorkspaceFeatures(workspaceFeatures("owner", false)).map(g => [g.id, g.features.map(f => f.id)]), [
    ["command", ["home"]], ["customers", ["customers"]], ["sales", ["quotes", "services"]],
    ["operations", ["bookings", "jobs", "my-visits", "team"]], ["finance", ["invoices"]],
    ["intelligence", ["intelligence", "smart-tasks", "workforce"]],
  ]);
  assert.deepEqual(groupWorkspaceFeatures(workspaceFeatures("member", false)).map(g => g.id), ["command", "customers", "operations", "intelligence"]);
  assert.deepEqual(groupWorkspaceFeatures(workspaceFeatures(null, false)).map(g => g.id), ["command"]);
});

test("one contacts system: owners reach every category from Contacts, and old addresses lead there (#1358)", async () => {
  const { CONTACT_CATEGORIES, contactCategory } = await import("../../client/src/lib/contact-categories.ts");
  assert.deepEqual(CONTACT_CATEGORIES.map(c => c.id), ["customers", "staff", "leads", "campaigns"]);
  assert.equal(contactCategory("leads"), "leads");
  assert.equal(contactCategory("nope"), "customers");
  assert.equal(contactCategory(null), "customers");
  assert.equal(workspaceFeatures("owner", false).find(f => f.id === "customers").href, "/app/contacts");
  const app = readFileSync(new URL("../../client/src/App.tsx", import.meta.url), "utf8");
  assert.equal((app.match(/<Route path="\/app\/contacts" component=\{ContactsPage\} \/>/g) || []).length, 2);
  assert.match(app, /<Route path="\/app\/customers"><Redirect to="\/app\/contacts\?category=customers" \/><\/Route>/);
  const page = readFileSync(new URL("../../client/src/pages/ContactsPage.tsx", import.meta.url), "utf8");
  for (const part of ["<CustomersPage />", "<TeamInvitations />", "<LeadInboxPage />", "<AllContacts />"]) assert.ok(page.includes(part), part);
});
