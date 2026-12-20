import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { litresToMl, odometer, serviceTypeKey, assetPath } from "../../client/src/lib/asset-entry.ts";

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
