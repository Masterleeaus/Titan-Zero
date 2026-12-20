import test from "node:test";
import assert from "node:assert/strict";
import { validateContext, validateEvidence, validateRequest } from "../../server/intelligence/contracts.ts";

const context = { companyId: "company-a", actorId: "owner-a", purpose: "booking.lookup", nowMs: 100 };
const evidence = { companyId: "company-a", recordId: "job-1", revision: "v3", source: "jobs", field: "status", value: "completed", observedAt: 90, expiresAt: 110 };
const request = (overrides = {}) => ({ version: 1, intent: { name: "job.status", slots: { job: "job-1" } }, evidence: [evidence], ...overrides });
const rejects = (fn) => assert.throws(fn, /INVALID_INTELLIGENCE_INPUT/);

test("valid scoped request is copied, frozen and versioned", () => {
  const input = request();
  const result = validateRequest(input, context);
  assert.equal(result.evidence[0].value, "completed");
  assert.equal(result.intent.slots.job, "job-1");
  assert.ok(Object.isFrozen(result.evidence[0]));
  assert.ok(Object.isFrozen(result.intent.slots));
  assert.ok(Object.isFrozen(result.evidence));
  input.evidence = [];
  assert.equal(result.evidence.length, 1);
});

test("wrong-company, future, expired and ambiguous duplicate evidence fails closed", () => {
  for (const item of [{ companyId: "company-b" }, { observedAt: 101 }, { expiresAt: 100 }, { revision: "" }]) {
    rejects(() => validateEvidence({ ...evidence, ...item }, context));
  }
  rejects(() => validateRequest(request({ evidence: [evidence, { ...evidence, revision: "v4" }] }), context));
});

test("request cannot claim authority or use another schema version", () => {
  rejects(() => validateRequest(request({ companyId: "company-b" }), context));
  rejects(() => validateRequest(request({ version: 2 }), context));
  rejects(() => validateRequest(request({ intent: { name: "job.status", slots: {}, approved: true } }), context));
  rejects(() => validateContext({ ...context, nowMs: Infinity }));
});

test("inherited, dangerous and accessor properties fail without evaluating getters", () => {
  let invoked = false;
  const getter = { name: "job.status", get slots() { invoked = true; return {}; } };
  rejects(() => validateRequest(request({ intent: getter }), context));
  assert.equal(invoked, false);
  rejects(() => validateRequest(request({ intent: Object.create({ name: "job.status", slots: {} }) }), context));
  rejects(() => validateRequest(request({ intent: { name: "job.status", slots: JSON.parse('{"__proto__":"x"}') } }), context));
  rejects(() => validateRequest(request({ intent: { name: "job.constructor", slots: {} } }), context));
});

test("size, nested slots, non-finite values and sparse evidence are rejected", () => {
  for (const value of [Infinity, NaN, { nested: true }, "x".repeat(2049)]) {
    rejects(() => validateRequest(request({ intent: { name: "job.status", slots: { value } } }), context));
  }
  rejects(() => validateRequest(request({ evidence: Array(65).fill(evidence) }), context));
  rejects(() => validateRequest(request({ evidence: Array(1) }), context));
  rejects(() => validateRequest(request({ intent: { name: "job.status", slots: Object.fromEntries(Array.from({ length: 33 }, (_, i) => ["slot" + i, i])) } }), context));
});


test("same-revision disagreement across sources fails before recommendation or routing", () => {
  const conflicting = { ...evidence, source: "inspection", value: "in_progress" };
  rejects(() => validateRequest(request({ evidence: [evidence, conflicting] }), context));
  rejects(() => validateRequest(request({ evidence: [conflicting, evidence] }), context));
  rejects(() => validateRequest(request({ evidence: [evidence, { ...conflicting, value: null }] }), context));
  rejects(() => validateRequest(request({ evidence: [{ ...evidence, value: 1 }, { ...conflicting, value: "1" }] }), context));
});

test("agreement is permitted as evidence, not authority; different records, fields and revisions remain distinct", () => {
  for (const other of [
    { ...evidence, source: "inspection" },
    { ...evidence, source: "inspection", revision: "v4", value: "in_progress" },
    { ...evidence, source: "inspection", field: "quality", value: "pending" },
    { ...evidence, source: "inspection", recordId: "job-2", value: "in_progress" }
  ]) {
    const result = validateRequest(request({ evidence: [evidence, other] }), context);
    assert.equal(result.evidence.length, 2);
    assert.equal("approved" in result, false);
    assert.equal("confidence" in result, false);
  }
});
