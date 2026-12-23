import test from "node:test";
import assert from "node:assert/strict";
import { resolveFact } from "../../server/intelligence/resolve-fact.ts";

const scope = { companyId: "company-a", actorId: "actor-a", field: "service.duration", nowMs: 100, verifiedOnly: false };
const candidate = (source, value, overrides = {}) => ({
  companyId: scope.companyId, actorId: scope.actorId, field: scope.field,
  evidenceId: source, revision: "v1", source, value, verified: true, observedAt: 90, expiresAt: 110, ...overrides,
});
const unknown = (reason) => ({ kind: "unknown", reason });

test("confirmed explicit, canonical, approved default and computation have ordered precedence", () => {
  const all = [candidate("computation", 30), candidate("default", 45), candidate("canonical", 60), candidate("explicit", 90)];
  assert.equal(resolveFact(scope, all).value, 90);
  assert.equal(resolveFact(scope, all.slice(0, 3)).value, 60);
  assert.deepEqual(resolveFact(scope, all.slice(0, 2)), {
    kind: "suggested", value: 45, source: "default", evidenceId: "default", revision: "v1", expiresAt: 110,
  });
  assert.equal(resolveFact(scope, all.slice(0, 1)).kind, "suggested");
});

test("unverified, stale and future facts cannot outrank a fresh canonical fact", () => {
  const canonical = candidate("canonical", false);
  for (const invalid of [{ verified: false }, { expiresAt: 100 }, { observedAt: 101 }]) {
    assert.equal(resolveFact(scope, [canonical, candidate("explicit", true, invalid)]).value, false);
  }
  assert.deepEqual(resolveFact(scope, [candidate("explicit", true, { verified: false })]), unknown("missing"));
});

test("consequential facts cannot be inferred from defaults or calculations", () => {
  const critical = { ...scope, verifiedOnly: true };
  assert.deepEqual(resolveFact(critical, [candidate("default", true), candidate("computation", true)]), unknown("missing"));
  assert.equal(resolveFact(critical, [candidate("canonical", false), candidate("default", true)]).kind, "known");
});

test("conflicting top priority facts abstain and equal values have deterministic provenance", () => {
  const a = candidate("explicit", 30, { evidenceId: "a" });
  const b = candidate("explicit", 45, { evidenceId: "b" });
  assert.deepEqual(resolveFact(scope, [a, b, candidate("canonical", 30)]), unknown("conflict"));
  const same = { ...b, value: 30 };
  assert.deepEqual(resolveFact(scope, [a, same]), resolveFact(scope, [same, a]));
  assert.equal(resolveFact(scope, [same, a]).evidenceId, "a");
});

test("wrong scope, duplicate ids, invalid values and excessive candidate counts fail closed", () => {
  for (const changes of [{ companyId: "company-b" }, { actorId: "actor-b" }, { field: "other" }, { value: Infinity }, { value: " " }, { revision: "" }, { source: "model" }]) {
    assert.deepEqual(resolveFact(scope, [candidate("canonical", 30, changes)]), unknown("invalid"));
  }
  const a = candidate("explicit", 30);
  assert.deepEqual(resolveFact(scope, [a, a]), unknown("invalid"));
  assert.deepEqual(resolveFact(scope, Array(65).fill(a)), unknown("invalid"));
  assert.deepEqual(resolveFact({ ...scope, nowMs: NaN }, []), unknown("invalid"));
});

test("candidate boundary rejects inherited, accessor, sparse and extra data without reading getters", () => {
  let reads = 0;
  const normal = candidate("canonical", 30);
  const accessor = { ...normal };
  Object.defineProperty(accessor, "value", { enumerable: true, get() { reads++; return 30; } });
  const arrayAccessor = [];
  Object.defineProperty(arrayAccessor, "0", { enumerable: true, get() { reads++; return normal; } });
  const hidden = { ...normal };
  Object.defineProperty(hidden, "value", { enumerable: false, value: 30 });
  for (const invalid of [[accessor], arrayAccessor, Array(1), [Object.create(normal)], [hidden], [{ ...normal, extra: true }], [{ ...normal, [Symbol("extra")]: true }]]) {
    assert.deepEqual(resolveFact(scope, invalid), unknown("invalid"));
  }
  assert.equal(reads, 0);
  assert.equal(resolveFact(scope, [Object.assign(Object.create(null), normal)]).value, 30);
  assert.equal(resolveFact(scope, Object.freeze([Object.freeze(normal)])).value, 30);
});
