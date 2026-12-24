// #707 / plugin #584: the stable links the Front Desk WordPress plugin opens in Titan Zero.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  FRONT_DESK_CONNECT_PATH, FRONT_DESK_TRIAL_PATH, FRONT_DESK_UPGRADE_PATH, commercialPlanOf, frontDeskConnectTarget, frontDeskPlanChoice, frontDeskPlans, frontDeskLaunchOffers,
  frontDeskUpgradeTarget, rememberFrontDeskReturn, returnablePath, takeFrontDeskReturn,
} from "../../client/src/lib/front-desk-links.ts";

const meta = (tier, origin = "native", funding = "managed") => ({
  titan_zero_commercial: { catalogue_version: "2026-12-19", tier, funding, origin, currency: "AUD" },
});
const plan = (name, features) => ({ name, features });

test("the plugin's upgrade link opens Billing > Plans for the plugin, keeping only a known plan", () => {
  assert.equal(frontDeskUpgradeTarget(""), "/app/billing?tab=plans&for=front-desk");
  assert.equal(frontDeskUpgradeTarget("?plan=assistant"), "/app/billing?tab=plans&for=front-desk&plan=assistant");
  assert.equal(frontDeskUpgradeTarget("?plan=agent_team&x=1"), "/app/billing?tab=plans&for=front-desk&plan=agent_team");
  assert.equal(frontDeskUpgradeTarget("?plan=enterprise"), "/app/billing?tab=plans&for=front-desk");
  assert.equal(frontDeskUpgradeTarget("?plan=https://evil.example"), "/app/billing?tab=plans&for=front-desk");
});

test("the plugin's trial link opens the same plans page marked as a trial", () => {
  assert.equal(FRONT_DESK_TRIAL_PATH, "/app/front-desk/trial");
  assert.equal(frontDeskUpgradeTarget("?plan=agent_team", true), "/app/billing?tab=plans&for=front-desk&plan=agent_team&trial=1");
  assert.deepEqual(frontDeskPlanChoice("?tab=plans&for=front-desk&trial=1"), { forFrontDesk: true, plan: null, trial: true });
  assert.deepEqual(frontDeskPlanChoice("?tab=plans&trial=1"), { forFrontDesk: false, plan: null, trial: false });
});

test("the plugin's connect link opens Settings > Front Desk", () => {
  assert.equal(frontDeskConnectTarget(), "/app/settings?tab=front-desk");
});

test("Billing reads whether it was opened for the plugin, and the plan only then", () => {
  assert.deepEqual(frontDeskPlanChoice("?tab=plans&for=front-desk&plan=agent_team"), { forFrontDesk: true, plan: "agent_team", trial: false });
  assert.deepEqual(frontDeskPlanChoice("?tab=plans&for=front-desk&plan=other"), { forFrontDesk: true, plan: null, trial: false });
  assert.deepEqual(frontDeskPlanChoice("?tab=plans&plan=assistant"), { forFrontDesk: false, plan: null, trial: false });
});

test("a plan's tier is read as strictly as the server's paid-AI check reads it", () => {
  assert.deepEqual(commercialPlanOf(meta("assistant")), { tier: "assistant", origin: "native", funding: "managed" });
  assert.equal(commercialPlanOf(null), null);
  assert.equal(commercialPlanOf({}), null);
  assert.equal(commercialPlanOf({ titan_zero_commercial: { ...meta("assistant").titan_zero_commercial, catalogue_version: "old" } }), null);
  assert.equal(commercialPlanOf({ titan_zero_commercial: { ...meta("assistant").titan_zero_commercial, currency: "USD" } }), null);
  assert.equal(commercialPlanOf({ titan_zero_commercial: { ...meta("assistant").titan_zero_commercial, tier: "free" } }), null);
  assert.equal(commercialPlanOf({ titan_zero_commercial: { ...meta("assistant").titan_zero_commercial, origin: "wordpress" } }), null);
});

test("the plugin sees only Assistant and Agent Teams, Assistant first, Titan Zero-funded before own-key", () => {
  const plans = [
    plan("free", {}), plan("legacy_pro", null), plan("team", meta("agent_team")), plan("assistant_byok", meta("assistant", "native", "byok")),
    plan("assistant", meta("assistant")),
  ];
  assert.deepEqual(frontDeskPlans(plans).map((p) => p.name), ["assistant", "assistant_byok", "team"]);
  assert.deepEqual(frontDeskPlans([plan("free", {})]), []);
});

test("unapproved Front Desk discovery refuses even a cached valid paid catalogue and leaves original contracts untouched",()=>{
 const cached=[plan("assistant",meta("assistant")),plan("team",meta("agent_team")),plan("free",{})];
 assert.equal(frontDeskPlans(cached).length,2,"old valid catalogue fixture");
 assert.deepEqual(frontDeskLaunchOffers(cached),[]);assert.equal(cached.length,3);
 assert.deepEqual(frontDeskLaunchOffers([]),[]);
});

test("plans sold only for plugin sites are left out: one plan covers the app and Front Desk, and this checkout refuses them", () => {
  const plans = [plan("app_assistant", meta("assistant")), plan("site_team", meta("agent_team", "plugin", "byok")), plan("app_team", meta("agent_team"))];
  assert.deepEqual(frontDeskPlans(plans).map((p) => p.name), ["app_assistant", "app_team"]);
  assert.deepEqual(frontDeskPlans([plan("site_assistant", meta("assistant", "plugin", "byok"))]), []);
});

function memoryStore() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k), map };
}

test("only the two plugin links come back after sign-in, and only once", () => {
  for (const path of [FRONT_DESK_CONNECT_PATH, FRONT_DESK_UPGRADE_PATH, `${FRONT_DESK_UPGRADE_PATH}?plan=assistant`, `${FRONT_DESK_UPGRADE_PATH}?plan=agent_team`, FRONT_DESK_TRIAL_PATH, `${FRONT_DESK_TRIAL_PATH}?plan=assistant`]) {
    const store = memoryStore();
    rememberFrontDeskReturn(path, store);
    assert.equal(takeFrontDeskReturn(store), path);
    assert.equal(takeFrontDeskReturn(store), null, "used once");
  }
  for (const path of ["/app/billing", "//evil.example/app/front-desk/connect", "/app/front-desk/upgrade?plan=assistant&next=//evil.example",
    "/app/front-desk/connect/../../admin", "https://evil.example/app/front-desk/connect", "/app/front-desk/upgrade?plan=other"]) {
    const store = memoryStore();
    rememberFrontDeskReturn(path, store);
    assert.equal(store.map.size, 0, path);
    assert.equal(returnablePath(path), null, path);
  }
});

test("a tampered stored value is not followed, and missing storage is harmless", () => {
  const store = memoryStore();
  store.setItem("tz.frontDeskReturnTo", "https://evil.example");
  assert.equal(takeFrontDeskReturn(store), null);
  assert.equal(store.map.size, 0);
  assert.equal(takeFrontDeskReturn(null), null);
  rememberFrontDeskReturn(FRONT_DESK_CONNECT_PATH, null);
  const throwing = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
  rememberFrontDeskReturn(FRONT_DESK_CONNECT_PATH, throwing);
  assert.equal(takeFrontDeskReturn(throwing), null);
});

test("the app mounts both plugin links and returns to them after sign-in", () => {
  const app = readFileSync(new URL("../../client/src/App.tsx", import.meta.url), "utf8");
  assert.equal(app.match(/<Route path=\{FRONT_DESK_UPGRADE_PATH\} component=\{FrontDeskUpgradeLink\} \/>/g)?.length, 2);
  assert.equal(app.match(/<Route path=\{FRONT_DESK_CONNECT_PATH\} component=\{FrontDeskConnectLink\} \/>/g)?.length, 2);
  assert.equal(app.match(/<Route path=\{FRONT_DESK_TRIAL_PATH\} component=\{FrontDeskTrialLink\} \/>/g)?.length, 2);
  assert.ok(app.indexOf("<Route path={FRONT_DESK_UPGRADE_PATH}") < app.indexOf('<Route path="/app/upgrade">'));
  assert.match(app, /loginForLocation\(window\.location\.pathname, window\.location\.search\)/);
  const login = readFileSync(new URL("../../client/src/pages/LoginPage.tsx", import.meta.url), "utf8");
  assert.equal(login.match(/frontDeskIntentDestination\(window\.location\.search\)/g)?.length, 2);
  const twoStep = readFileSync(new URL("../../client/src/lib/two-step.ts", import.meta.url), "utf8");
  assert.match(twoStep, /continueFrontDeskIntent\("\/two-step", window\.location\.search\)/);
  assert.match(twoStep, /return frontDeskIntentDestination/);
  const upgrade = readFileSync(new URL("../../client/src/pages/Upgrade.tsx", import.meta.url), "utf8");
  const active=upgrade.slice(upgrade.indexOf('export function UpgradePlansContent()'),upgrade.indexOf('export function LegacySubscriptionOffersCandidate()'));
  assert.match(active,/data-testid="subscription-discovery-held"/);assert.match(active,/href=\{FRONT_DESK_CONNECT_PATH\}/);assert.doesNotMatch(active,/LegacySubscriptionOffersCandidate|useQuery|useMutation|checkout\.razorpay|apiRequest\(/);

});

test("a business owner or admin sees Settings > Front Desk, not only a platform admin", () => {
  const settings = readFileSync(new URL("../../client/src/pages/Settings.tsx", import.meta.url), "utf8");
  assert.match(settings, /const canManageFrontDesk = frontDeskScope\.valid;/);
  assert.match(settings, /frontDesk: canManageFrontDesk,/);
  assert.equal(settings.match(/\{canManageFrontDesk && \(/g)?.length, 2, "the tab and its content");
  assert.doesNotMatch(settings, /\{user\?\.role === "admin" && \(\s*<Tabs(Trigger|Content) value="front-desk"/);
});

test("plugin-origin billing preserves existing owner-scoped subscription management; native upgrades use filtered plans", () => {
  const billing = readFileSync(new URL("../../client/src/pages/Billing.tsx", import.meta.url), "utf8");
  assert.match(billing, /get\("origin"\) === "plugin" \? <PluginBilling \/> : <NativeBilling \/>/);
  assert.doesNotMatch(billing, /<Redirect to=\{frontDeskUpgradeTarget/);
});
