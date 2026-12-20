import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { litresToMl, odometer, serviceTypeKey, assetPath, prepareRegistration, prepareFuel, prepareService, confirmsAttempt, latestRequests, assetPaging, ASSET_PAGE_SIZE, attemptKey, readAttempt, writeAttempt, clearAttempt, validAttempt } from "../../client/src/lib/asset-entry.ts";

const read = (rel) => readFileSync(new URL("../../" + rel, import.meta.url), "utf8");

test("fleet entry helpers only produce values the API accepts", () => {
  assert.equal(litresToMl("45.5"), 45500);
  assert.equal(litresToMl("0"), null);
  assert.equal(litresToMl("abc"), null);
  assert.equal(litresToMl("1001"), null);
  assert.equal(odometer(""), null);
  assert.equal(odometer("12000"), 12000);
  assert.equal(odometer("12.5"), undefined);
  assert.equal(odometer("-1"), undefined);
  assert.equal(serviceTypeKey("Oil change"), "oil_change");
  assert.equal(serviceTypeKey("  Tyres & brakes "), "tyres_brakes");
  assert.equal(serviceTypeKey("123"), null);
  assert.throws(() => assetPath("not-a-uuid"), /Invalid asset identifier/);
  assert.equal(assetPath("11111111-1111-4111-8111-111111111111", "/condition"), "/11111111-1111-4111-8111-111111111111/condition");
});

test("assets page is mounted only behind its client flag and fleet stays behind its own flag", () => {
  const app = read("client/src/App.tsx");
  assert.match(app, /VITE_BUSINESS_ASSETS_ENABLED==="true"&&<Route path="\/app\/assets" component=\{AssetsPage\} \/>/);
  const nav = read("client/src/lib/workspace-navigation.ts");
  assert.match(nav, /id: "assets", href: "\/app\/assets"[^\n]*access: "manager", assets: true/);
  assert.match(nav, /!feature\.assets \|\| import\.meta\.env\?\.VITE_BUSINESS_ASSETS_ENABLED==="true"/);
  const page = read("client/src/pages/AssetsPage.tsx");
  assert.match(page, /const fleetEnabled = import\.meta\.env\.VITE_BUSINESS_FLEET_ENABLED === "true";/);
  assert.match(page, /fleetEnabled && asset\.assetType === "vehicle"/);
});

test("a lost response followed by retry replays the same record instead of creating a second one", async () => {
  let ids = 0;
  const newId = () => "00000000-0000-4000-8000-" + String(++ids).padStart(12, "0");
  // Minimal stand-in for the server's exact-key replay: the same id with the same body returns the stored row.
  const stored = new Map();
  let loseNextResponse = true;
  const server = async (body) => {
    const key = body.assetId ?? body.id;
    const old = stored.get(key);
    if (old && JSON.stringify(old) !== JSON.stringify(body)) throw new Error("conflict");
    stored.set(key, body);
    if (loseNextResponse) { loseNextResponse = false; throw new Error("network"); }
    return { ...body, id: key };
  };
  const attempt = prepareRegistration({ assetType: "vehicle", name: " Van 1 ", serialNumber: "  ", conditionState: "good" }, newId);
  assert.ok(Object.isFrozen(attempt));
  assert.equal(attempt.name, "Van 1");
  assert.equal(attempt.serialNumber, null);
  await assert.rejects(server(attempt), /network/);
  const saved = await server(attempt);
  assert.equal(stored.size, 1);
  assert.ok(confirmsAttempt(saved, attempt.assetId));
  const fuel = prepareFuel({ odometerKm: 1200, fuelMl: 45000, isFullTank: true }, new Date("2026-12-20T01:02:03.000Z"), newId);
  assert.equal(fuel.filledAt, "2026-12-20T01:02:03.000Z");
  assert.ok(Object.isFrozen(fuel));
  const service = prepareService({ servicedOn: "2026-12-20", serviceType: "oil_change", odometerKm: null }, newId);
  assert.equal(service.odometerSuspect, false);
  assert.notEqual(fuel.id, service.id);
});

test("only the matching saved record counts as a confirmed save", () => {
  const id = "11111111-1111-4111-8111-111111111111", asset = "22222222-2222-4222-8222-222222222222";
  assert.equal(confirmsAttempt({ id, assetId: asset }, id, asset), true);
  assert.equal(confirmsAttempt({ id: asset, assetId: asset }, id, asset), false);
  assert.equal(confirmsAttempt({ id, assetId: id }, id, asset), false);
  assert.equal(confirmsAttempt(null, id), false);
});

test("an older list response never replaces a newer filter or page", async () => {
  const latest = latestRequests();
  const applied = [];
  let releaseOld;
  const slow = new Promise((resolve) => { releaseOld = resolve; });
  const run = async (label, result) => { const n = latest.begin(); const rows = await result; if (latest.isCurrent(n)) applied.push(label + ":" + rows); };
  const first = run("all", slow);
  await run("vehicle", Promise.resolve("v"));
  releaseOld("everything");
  await first;
  assert.deepEqual(applied, ["vehicle:v"]);
});

test("a full page offers the next page instead of looking complete", () => {
  assert.equal(ASSET_PAGE_SIZE, 100);
  assert.deepEqual(assetPaging(0, 100), { from: 1, to: 100, hasPrevious: false, hasNext: true, previous: 0, next: 100 });
  assert.deepEqual(assetPaging(100, 7), { from: 101, to: 107, hasPrevious: true, hasNext: false, previous: 0, next: 200 });
  assert.equal(assetPaging(0, 0).from, 0);
});

test("the page clears entered values only after a confirmed save and keeps the exact attempt for retry", () => {
  const page = read("client/src/pages/AssetsPage.tsx");
  assert.match(page, /try \{ await send\(attempt\); clearAttempt\(localStorage, key\); setPending\(null\); return true; \}/);
  assert.match(page, /if \(ok\) \{ setLitres\(""\); setFuelKm\(""\); void load\(\); \}/);
  assert.match(page, /fuel\.save\(fuel\.pending, sendFuel\)/);
  assert.match(page, /registerAsset\(scope, x\)/);
  assert.doesNotMatch(read("client/src/lib/asset-register-client.ts"), /randomUUID/);
  assert.match(page, /latest\.current\.isCurrent\(n\)/);
});

const memoryStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), size: () => m.size }; };
const CO = "11111111-1111-4111-8111-111111111111", VAN = "33333333-3333-4333-8333-333333333333";

test("an unconfirmed attempt survives unmount and remount, so re-entry retries the same record", async () => {
  const store = memoryStore(), key = attemptKey(CO, "owner", "fuel", VAN);
  let ids = 0;
  const first = prepareFuel({ odometerKm: 10, fuelMl: 1000, isFullTank: true }, new Date("2026-12-20T00:00:00.000Z"), () => "00000000-0000-4000-8000-00000000000" + ++ids);
  // Save: journal first, the request commits, the response is lost, then the form unmounts.
  writeAttempt(store, key, first);
  const records = new Map([[first.id, first]]);
  // Remount: the panel reads the journal instead of starting blank.
  const restored = readAttempt(store, key, "fuel");
  assert.equal(restored.unreadable, false);
  assert.deepEqual(restored.attempt, first);
  assert.ok(Object.isFrozen(restored.attempt));
  records.set(restored.attempt.id, restored.attempt);
  assert.equal(records.size, 1);
  clearAttempt(store, key);
  assert.equal(readAttempt(store, key, "fuel").attempt, null);
});

test("attempt keys are scoped by company, actor, action and asset, and bad journal entries are reported", () => {
  assert.notEqual(attemptKey(CO, "owner", "fuel", VAN), attemptKey(CO, "owner", "service", VAN));
  assert.notEqual(attemptKey(CO, "owner", "fuel", VAN), attemptKey(CO, "staff", "fuel", VAN));
  assert.throws(() => attemptKey("nope", "owner", "register"), /Invalid asset attempt scope/);
  const store = memoryStore(), key = attemptKey(CO, "owner", "register");
  store.setItem(key, "{not json");
  assert.deepEqual(readAttempt(store, key, "register"), { attempt: null, unreadable: true });
  store.setItem(key, JSON.stringify({ assetId: VAN, assetType: "vehicle", name: "Van", serialNumber: null, conditionState: "good", extra: 1 }));
  assert.equal(readAttempt(store, key, "register").unreadable, true);
  assert.equal(validAttempt("service", { id: VAN, servicedOn: "2026-12-20", serviceType: "oil_change", odometerKm: null, odometerSuspect: false }), true);
  assert.equal(validAttempt("service", { id: VAN, servicedOn: "2026-12-20", serviceType: "Oil change", odometerKm: null, odometerSuspect: false }), false);
});

test("an old save callback refreshes the view showing now, not the one it was created in", async () => {
  // Mirrors AssetsPage: load() reads the current filter from a ref and only the newest request applies.
  const latest = latestRequests();
  const view = { current: { filter: "", offset: 0 } };
  let shown = null;
  const fetchRows = async (filter) => filter || "all";
  const load = async () => { const { filter } = view.current; const n = latest.begin(); const rows = await fetchRows(filter); if (latest.isCurrent(n)) shown = { filter, rows }; };
  const oldSaveCallback = () => load();
  view.current = { filter: "vehicle", offset: 0 };
  await load();
  await oldSaveCallback();
  assert.deepEqual(shown, { filter: "vehicle", rows: "vehicle" });
  const page = read("client/src/pages/AssetsPage.tsx");
  assert.match(page, /const \{ filter: type, offset: from \} = view\.current;/);
  assert.match(page, /writeAttempt\(localStorage, key, attempt\); setPending\(attempt\);/);
  assert.match(page, /if \(running\.current\) return false;/);
});
