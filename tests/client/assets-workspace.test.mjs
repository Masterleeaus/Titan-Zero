import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { litresToMl, odometer, serviceTypeKey, assetPath, prepareRegistration, prepareFuel, prepareService, confirmsAttempt, confirmsRegistration, confirmsFleetRecord, confirmsConditionChange, latestRequests, assetPaging, ASSET_PAGE_SIZE, attemptKey, readAttempt, writeAttempt, clearAttempt, validAttempt, runAttemptSave, runAttemptDiscard } from "../../client/src/lib/asset-entry.ts";

const read = (rel) => readFileSync(new URL("../../" + rel, import.meta.url), "utf8");

test("fleet entry helpers only produce values the API accepts", () => {
  assert.equal(litresToMl("45.5"), 45500);
  assert.equal(litresToMl("0"), null);
  assert.equal(litresToMl("abc"), null);
  assert.equal(litresToMl("1001"), null);
  assert.equal(litresToMl("0.0004"), null);
  assert.equal(litresToMl("0.001"), 1);
  assert.equal(litresToMl("1e1"), null);
  assert.equal(litresToMl("0x10"), null);
  assert.equal(odometer(""), null);
  assert.equal(odometer("12000"), 12000);
  assert.equal(odometer("12.5"), undefined);
  assert.equal(odometer("-1"), undefined);
  assert.equal(odometer("0x10"), undefined);
  assert.equal(odometer("1e3"), undefined);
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
  assert.equal(confirmsAttempt({id}, id, asset), false);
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
  assert.match(page, /case "saved": setError\(""\); return true;/);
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
  assert.match(page, /runAttemptSave\(\{ store: localStorage, key, kind, attempt, send, lock: browserLock \}\)/);
  assert.match(page, /if \(running\.current\) return null;/);
  assert.match(page, /navigator\.locks\.request\(key, \{ mode: "exclusive", ifAvailable: true \}/);
});

// One shared storage and one shared lock stand in for two browser tabs.
function sharedLock() {
  const held = new Set();
  return async (key, work) => { if (held.has(key)) return null; held.add(key); try { return await work(); } finally { held.delete(key); } };
}
const att = (n) => Object.freeze({ id: "00000000-0000-4000-8000-00000000000" + n, filledAt: "2026-12-20T00:00:00.000Z", odometerKm: null, fuelMl: 1000, isFullTank: true, odometerSuspect: false });

test("two tabs: a tab cannot overwrite or clear another tab's unconfirmed save", async () => {
  const store = memoryStore(), lock = sharedLock(), key = attemptKey(CO, "owner", "fuel", VAN);
  const committed = [];
  let releaseA; const slowA = new Promise((r) => { releaseA = r; });
  // Tab A starts a save and waits for its response while holding the lock.
  const a = runAttemptSave({ store, key, kind: "fuel", attempt: att(1), lock, send: async (x) => { committed.push(x.id); await slowA; } });
  await new Promise((r) => setImmediate(r));
  // Tab B tries meanwhile: refused, nothing written, nothing sent.
  const b = await runAttemptSave({ store, key, kind: "fuel", attempt: att(2), lock, send: async (x) => { committed.push(x.id); } });
  assert.equal(b.status, "busy");
  assert.equal(store.getItem(key), JSON.stringify(att(1)));
  releaseA();
  assert.equal((await a).status, "saved");
  assert.equal(store.getItem(key), null);
  // Tab B now saves ID 2, which commits but loses its response: the journal keeps ID 2.
  const lost = await runAttemptSave({ store, key, kind: "fuel", attempt: att(2), lock, send: async (x) => { committed.push(x.id); throw new Error("network"); } });
  assert.equal(lost.status, "failed");
  // A stale tab with no pending attempt tries ID 3: refused, and shown ID 2 to retry instead.
  const stale = await runAttemptSave({ store, key, kind: "fuel", attempt: att(3), lock, send: async (x) => { committed.push(x.id); } });
  assert.equal(stale.status, "conflict");
  assert.deepEqual(stale.pending, att(2));
  // A tab discarding what it saw earlier (ID 1) cannot remove ID 2.
  const wrongDiscard = await runAttemptDiscard({ store, key, kind: "fuel", observedRaw: JSON.stringify(att(1)), shown: att(1), lock });
  assert.equal(wrongDiscard.status, "changed");
  assert.equal(store.getItem(key), JSON.stringify(att(2)));
  assert.deepEqual(committed, [att(1).id, att(2).id]);
  assert.equal((await runAttemptDiscard({ store, key, kind: "fuel", observedRaw: JSON.stringify(att(2)), shown: att(2), lock })).status, "discarded");
});

test("a confirmed save stays confirmed when journal cleanup fails, and a failed discard keeps the journal", async () => {
  const base = memoryStore(), key = attemptKey(CO, "owner", "fuel", VAN);
  let failRemove = true;
  const store = { getItem: base.getItem, setItem: base.setItem, removeItem: (k) => { if (failRemove) throw new Error("quota"); base.removeItem(k); } };
  const saved = await runAttemptSave({ store, key, kind: "fuel", attempt: att(4), lock: sharedLock(), send: async () => ({}) });
  assert.equal(saved.status, "saved_cleanup_failed");
  const kept = await runAttemptDiscard({ store, key, kind: "fuel", observedRaw: JSON.stringify(att(4)), shown: att(4), lock: sharedLock() });
  assert.equal(kept.status, "storage_failed");
  assert.deepEqual(kept.pending, att(4));
  assert.equal(store.getItem(key), JSON.stringify(att(4)));
  failRemove = false;
  assert.equal((await runAttemptDiscard({ store, key, kind: "fuel", observedRaw: JSON.stringify(att(4)), shown: att(4), lock: sharedLock() })).status, "discarded");
  assert.equal((await runAttemptSave({ store, key, kind: "fuel", attempt: att(5), lock: null, send: async () => { throw new Error("must not send"); } })).status, "unavailable");
});

test("a stale Dismiss of a malformed entry cannot erase a newer valid attempt from another tab", async () => {
  const store = memoryStore(), lock = sharedLock(), key = attemptKey(CO, "owner", "fuel", VAN);
  store.setItem(key, "{broken");
  // Tab A loaded and saw the malformed entry.
  const seenByA = store.getItem(key);
  // Tab B dismisses it, then saves ID 6, which commits but loses its response.
  assert.equal((await runAttemptDiscard({ store, key, kind: "fuel", observedRaw: "{broken", shown: null, lock })).status, "discarded");
  assert.equal((await runAttemptSave({ store, key, kind: "fuel", attempt: att(6), lock, send: async () => { throw new Error("network"); } })).status, "failed");
  // Tab A's stale Dismiss is refused and shows B's attempt instead.
  const stale = await runAttemptDiscard({ store, key, kind: "fuel", observedRaw: seenByA, shown: null, lock });
  assert.equal(stale.status, "changed");
  assert.deepEqual(stale.pending, att(6));
  assert.equal(store.getItem(key), JSON.stringify(att(6)));
  // A tab that saw nothing can't remove it either.
  assert.equal((await runAttemptDiscard({ store, key, kind: "fuel", observedRaw: null, shown: null, lock })).status, "changed");
  // A save attempt from a tab over the malformed entry reports a conflict and sends nothing.
  store.setItem(key, "{broken");
  let sent = false;
  const over = await runAttemptSave({ store, key, kind: "fuel", attempt: att(7), lock, send: async () => { sent = true; } });
  assert.equal(over.status, "conflict");
  assert.equal(over.pending, null);
  assert.equal(sent, false);
});

test("a confirmed save whose note couldn't be cleared offers Dismiss, not Retry", () => {
  const page = read("client/src/pages/AssetsPage.tsx");
  assert.match(page, /setMode\(out\.status === "saved_cleanup_failed" \? "cleanup" : "unconfirmed"\)/);
  assert.match(page, /\{pending && !cleanup \? children : null\}/);
  assert.match(page, /runAttemptDiscard\(\{ store: localStorage, key, kind, observedRaw, shown: pending, lock: browserLock \}\)/);
});

test("registration, condition and fuel/service receipts cannot confirm mismatched or partial evidence", () => {
  const registration = prepareRegistration({assetType:"vehicle",name:"Van",serialNumber:"TZ-1",conditionState:"new"},()=>VAN);
  const {assetId,...fields}=registration;
  const row={...fields,id:assetId,companyId:CO,version:1,lifecycleState:"registered"};
  assert.ok(confirmsRegistration(row,registration));
  assert.equal(confirmsRegistration({...row,name:"Other"},registration),false);
  assert.equal(confirmsRegistration({...row,version:2},registration),false);
  assert.equal(confirmsRegistration({...row,lifecycleState:"available"},registration),false);
  assert.ok(confirmsConditionChange({...row,conditionState:"damaged",lifecycleState:"damaged",version:2},row,"damaged"));
  assert.equal(confirmsConditionChange({...row,conditionState:"damaged",lifecycleState:"damaged",version:2,id:CO},row,"damaged"),false);
  assert.equal(confirmsConditionChange({...row,conditionState:"damaged",lifecycleState:"registered",version:2},row,"damaged"),false);
  assert.equal(confirmsConditionChange({...row,conditionState:"damaged",lifecycleState:"damaged",version:1},row,"damaged"),false);
  assert.equal(confirmsConditionChange({...row,conditionState:"damaged",lifecycleState:"damaged",version:2},{...row,lifecycleState:"assigned"},"damaged"),false);
  const fuel=prepareFuel({odometerKm:42,fuelMl:25000,isFullTank:true},new Date("2026-12-20T12:00:00.000Z"),()=>CO);
  assert.ok(confirmsFleetRecord({...fuel,assetId:VAN},VAN,fuel));
  assert.equal(confirmsFleetRecord({id:fuel.id,assetId:VAN},VAN,fuel),false);
  assert.equal(confirmsFleetRecord({...fuel,assetId:VAN,fuelMl:1},VAN,fuel),false);
  assert.equal(confirmsFleetRecord({...fuel,assetId:CO},VAN,fuel),false);
  const service=prepareService({servicedOn:"2026-12-20",serviceType:"oil_change",odometerKm:null},()=>CO);
  assert.ok(confirmsFleetRecord({...service,assetId:VAN},VAN,service));
  assert.equal(confirmsFleetRecord({...service,assetId:VAN,odometerKm:0},VAN,service),false);
});
