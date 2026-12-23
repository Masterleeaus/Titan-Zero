import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const wizard = readFileSync(new URL("../../client/src/pages/InstallWizard.tsx", import.meta.url), "utf8");
const routes = readFileSync(new URL("../../server/routes/public-routes.ts", import.meta.url), "utf8");
const route = routes.split('router.post("/api/installer/install"')[1].split('router.use(')[0];

test("setup token is an explicit masked entry and only sent in the request header", () => {
  assert.match(wizard, /id="setupToken" type="password" autoComplete="off"/);
  assert.match(wizard, /"X-Install-Token": token/);
  assert.match(wizard, /setSetupToken\(""\)/);
  const body = wizard.split("body: JSON.stringify({")[1].split("}),")[0];
  assert.doesNotMatch(body, /token/i);
  assert.doesNotMatch(wizard, /localStorage|sessionStorage|VITE_INSTALL_SETUP_TOKEN/);
});
test("failure returns to the form; unsuccessful checks remain visible; requests are bounded", () => {
  assert.match(wizard, /onError:[\s\S]*?setStep\("form"\)/);
  assert.match(wizard, /checkData\?\.canInstall && !isChecking/);
  assert.match(wizard, /AbortSignal\.timeout\(15000\)/);
  assert.match(wizard, /AbortSignal\.timeout\(120000\)/);
});
test("admin key preflight and database lock precede live recheck and first write", () => {
  const ordered = ["checkInstallAllowed(", "loadCredentialKey()", "db.transaction", "pg_try_advisory_xact_lock", "tx.select", "runAllSeedsForInstaller()", "tx.insert(users)", "await tx.execute", "res.status(result.status)"];
  let last = -1;
  for (const term of ordered) {
    const at = route.indexOf(term, last + 1);
    assert.ok(at > last, term);
    last = at;
  }
  assert.match(route, /status: 409/);
  assert.match(route, /res\.status\(503\)/);
});
