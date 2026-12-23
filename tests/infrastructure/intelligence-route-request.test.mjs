import assert from "node:assert/strict";
import test from "node:test";
import { routeRequest, routeReceipt, MAX_FALLBACK_TEXT } from "../../server/intelligence/route-request.ts";

const context = { companyId: "c1", actorId: "a1", purpose: "assistant", nowMs: 100 };
const definitions = [{ name: "booking.read", aliases: ["find booking"], requiredSlots: ["id"] }];
const fact = (overrides = {}) => ({
  companyId: "c1", actorId: "a1", field: "id", evidenceId: "e1", revision: "r1",
  source: "canonical", value: "booking-1", verified: true, observedAt: 90, expiresAt: 110, ...overrides,
});
const route = (text, facts = [fact()], defs = definitions) => routeRequest(context, text, defs, facts);

test("exact request with verified facts is answered deterministically without a model", () => {
  const decision = route("find booking");
  assert.equal(decision.kind, "deterministic");
  assert.equal(decision.intent.name, "booking.read");
  assert.equal(decision.intent.slots.id, "booking-1");
  assert.equal(decision.modelCallAvoided, true);
  assert.ok(Object.isFrozen(decision));
});

test("missing consequential facts ask a question instead of calling a model", () => {
  const decision = route("find booking", []);
  assert.deepEqual(decision, { kind: "clarify", missing: ["id"], modelCallAvoided: true });
});

test("ambiguous exact matches ask the user to choose and never fall back", () => {
  const defs = [...definitions, { name: "other.read", aliases: ["find booking"], requiredSlots: [] }];
  const decision = route("find booking", [fact()], defs);
  assert.deepEqual(decision, { kind: "choose", candidates: ["booking.read", "other.read"], modelCallAvoided: true });
});

test("invalid or hostile input is rejected and never sent to a model", () => {
  assert.deepEqual(route("find\u200b booking"), { kind: "reject", modelCallAvoided: true });
  assert.deepEqual(route("find booking", [fact({ companyId: "c2" })]), { kind: "reject", modelCallAvoided: true });
  assert.deepEqual(route(42), { kind: "reject", modelCallAvoided: true });
});

test("only unmatched text may reach the bounded model fallback", () => {
  const decision = route("summarise everything then cancel it");
  assert.deepEqual(decision, {
    kind: "model_fallback",
    reason: "unsupported",
    fallback: { maxTextChars: MAX_FALLBACK_TEXT, maxCalls: 1 },
    modelCallAvoided: false,
  });
  assert.ok(Object.isFrozen(decision.fallback));
});

test("fallback is only a planning candidate at the exact text limit", () => {
  const decision = route("x".repeat(MAX_FALLBACK_TEXT));
  assert.equal(decision.kind, "model_fallback");
  assert.deepEqual(routeReceipt(decision), { route: "model_fallback", modelCallAvoided: false });
  assert.equal(Object.hasOwn(decision, "text"), false);
  assert.equal(Object.hasOwn(decision, "facts"), false);
});

test("oversized unmatched text is rejected rather than forwarded", () => {
  assert.deepEqual(route("x".repeat(MAX_FALLBACK_TEXT + 1)), { kind: "reject", modelCallAvoided: true });
});

test("receipt records the route and whether a model call was avoided", () => {
  assert.deepEqual(routeReceipt(route("find booking")), { route: "deterministic", modelCallAvoided: true });
  assert.deepEqual(routeReceipt(route("find booking", [])), { route: "clarify", modelCallAvoided: true });
  assert.deepEqual(routeReceipt(route("unknown request")), { route: "model_fallback", modelCallAvoided: false });
});

test("a foreign or malformed evidence projection cannot request a model or clarification choices", () => {
  const ambiguous = [...definitions, { name: "other.read", aliases: ["find booking"], requiredSlots: [] }];
  for (const facts of [[fact({ companyId: "c2" })], [fact({ actorId: "a2" })], [fact(), fact()], [fact({ revision: "" })], null]) {
    const expected = { kind: "reject", modelCallAvoided: true };
    assert.deepEqual(route("unknown request", facts), expected);
    assert.deepEqual(route("find booking", facts, ambiguous), expected);
  }
  assert.equal(route("unknown request", [fact()]).kind, "model_fallback");
  assert.equal(route("find booking", [fact()], ambiguous).kind, "choose");
});

test("hostile fact objects cannot turn an unmatched request into a model fallback", () => {
  let reads = 0;
  const input = fact();
  Object.defineProperty(input, "value", { enumerable: true, get() { reads++; return "booking-1"; } });
  const array = [];
  Object.defineProperty(array, "0", { enumerable: true, get() { reads++; return fact(); } });
  for (const evidence of [[input], array, Array(1), [Object.create(fact())]]) {
    assert.deepEqual(route("unknown request", evidence), { kind: "reject", modelCallAvoided: true });
  }
  assert.equal(reads, 0);
});
