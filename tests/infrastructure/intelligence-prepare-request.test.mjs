import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareLocalRequest } from '../../server/intelligence/prepare-request.ts';
const context = { companyId: 'c1', actorId: 'a1', purpose: 'assistant', nowMs: 100 };
const definitions = [{ name: 'booking.read', aliases: ['find booking'], requiredSlots: ['id'] }];
const fact = (overrides = {}) => ({ companyId: 'c1', actorId: 'a1', field: 'id', evidenceId: 'e1', revision: 'r1', source: 'canonical', value: 'booking-1', verified: true, observedAt: 90, expiresAt: 110, ...overrides });
const prepare = (facts, text = 'find booking', defs = definitions) => prepareLocalRequest(context, text, defs, facts);
test('exact intent composes with verified fact precedence and provenance', () => {
  const result = prepare([fact(), fact({ evidenceId: 'e2', source: 'explicit', value: 'booking-2' })]);
  assert.equal(result.kind, 'prepared');
  assert.equal(result.intent.name, 'booking.read');
  assert.equal(result.intent.slots.id, 'booking-2');
  assert.equal(result.provenance.id.evidenceId, 'e2');
  assert.equal(result.provenance.id.expiresAt, 110);
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.intent.slots) && Object.isFrozen(result.provenance));
});
test('missing, stale, suggested or conflicting slots require clarification', () => {
  for (const facts of [[], [fact({ expiresAt: 100 })], [fact({ source: 'default' })], [fact({ source: 'computation' })], [fact(), fact({ evidenceId: 'e2', value: 'other' })]]) {
    assert.deepEqual(prepare(facts), { kind: 'clarify', missing: ['id'] });
  }
});
test('foreign scope, unexpected fields, duplicate evidence and malformed facts fail closed', () => {
  for (const facts of [[fact({ companyId: 'c2' })], [fact({ actorId: 'a2' })], [fact({ field: 'other' })], [fact(), fact()], [fact({ value: Infinity })]]) assert.equal(prepare(facts).kind, 'invalid');
  assert.equal(prepare([], 'find booking', [{ ...definitions[0], requiredSlots: ['companyId'] }]).kind, 'invalid');
  assert.equal(prepare([], 'find booking', [{ ...definitions[0], requiredSlots: ['id', 'id'] }]).kind, 'invalid');
});
test('unsupported or ambiguous requests do not invent an intent', () => {
  assert.equal(prepare([], 'find booking then cancel it').kind, 'unsupported');
  assert.equal(prepare([], 'find booking', []).kind, 'unsupported');
  assert.equal(prepare([], 'find booking', [...definitions, { name: 'other.read', aliases: ['find booking'], requiredSlots: [] }]).kind, 'ambiguous');
  assert.equal(prepare([], 'find\u200b booking').kind, 'invalid');
});
test('zero-required-slot requests need no evidence or provider', () => {
  const result = prepare([], 'help', [{ name: 'help.read', aliases: ['help'], requiredSlots: [] }]);
  assert.equal(result.kind, 'prepared');
  assert.deepEqual(Object.keys(result.intent.slots), []);
  assert.deepEqual(Object.keys(result.provenance), []);
});

test('ambiguity preserves only exact scoped choices, without ranking or selecting an action', () => {
  const defs = [
    { name: 'other.read', aliases: ['find booking'], requiredSlots: [] },
    definitions[0],
    { name: 'unrelated.read', aliases: ['other request'], requiredSlots: [] },
  ];
  const expected = { kind: 'ambiguous', candidates: ['booking.read', 'other.read'] };
  for (const catalogue of [defs, [...defs].reverse()]) {
    const result = prepare([], 'find booking', catalogue);
    assert.deepEqual(result, expected);
    assert.ok(Object.isFrozen(result) && Object.isFrozen(result.candidates));
  }
  assert.deepEqual(prepare([], 'find booking', [defs[0]]).kind, 'prepared');
  assert.deepEqual(prepare([], 'find booking then cancel it', defs), { kind: 'unsupported' });
  assert.equal(prepare([], 'find booking', [...defs, { name: 'constructor', aliases: [], requiredSlots: [] }]).kind, 'invalid');
});

test('ambiguity returns every exact candidate within the existing catalogue bound', () => {
  const defs = Array.from({ length: 128 }, (_, i) => ({ name: `read.${String(i).padStart(3, '0')}`, aliases: ['find booking'], requiredSlots: [] }));
  const result = prepare([], 'find booking', defs);
  assert.equal(result.kind, 'ambiguous');
  assert.deepEqual(result.candidates, defs.map(d => d.name));
  assert.equal(prepare([], 'find booking', [...defs, { name: 'extra.read', aliases: ['find booking'], requiredSlots: [] }]).kind, 'invalid');
});

test('scope and evidence integrity are checked before unmatched or ambiguous routes', () => {
  const ambiguous = [...definitions, { name: 'other.read', aliases: ['find booking'], requiredSlots: [] }];
  const malformed = [
    [fact({ companyId: 'c2' })], [fact({ actorId: 'a2' })], [fact(), fact()],
    [fact({ revision: '' })], [fact({ field: 'companyId' })], [fact({ value: Infinity })],
    [null], null, Array.from({ length: 65 }, (_, i) => fact({ evidenceId: 'e' + i })),
  ];
  for (const facts of malformed) {
    assert.equal(prepare(facts, 'unknown request').kind, 'invalid');
    assert.equal(prepare(facts, 'find booking', ambiguous).kind, 'invalid');
  }
  assert.equal(prepare([fact()], 'unknown request').kind, 'unsupported');
  assert.equal(prepare([fact()], 'find booking', ambiguous).kind, 'ambiguous');
  assert.equal(prepare([fact({ expiresAt: 100 })], 'unknown request').kind, 'unsupported');
});


test('malformed unselected capability slots fail closed before unsupported or ambiguous routes', () => {
  for (const requiredSlots of [undefined, null, ['companyId'], ['id','id'], Array(1), Array.from({length:33}, (_,i)=>'slot'+i)]) {
    const malformed = {name:'other.read',aliases:['find booking'],requiredSlots};
    const catalogue = [...definitions, malformed];
    assert.equal(prepare([], 'unknown request', catalogue).kind, 'invalid');
    assert.equal(prepare([], 'find booking', catalogue).kind, 'invalid');
  }
  assert.equal(prepare([], 'unknown request', [...definitions, {name:'other.read',aliases:['other'],requiredSlots:[]}]).kind, 'unsupported');
});

test('catalogue and slot accessors or inherited required slots are rejected without invocation', () => {
  let invoked = false;
  const getter = {name:'other.read',aliases:['other'],get requiredSlots(){invoked=true;return [];}};
  const slots = [];
  Object.defineProperty(slots,'0',{get(){invoked=true;return 'id';},enumerable:true});
  const inherited = Object.assign(Object.create({requiredSlots:[]}),{name:'other.read',aliases:['other']});
  for (const bad of [getter,{name:'other.read',aliases:['other'],requiredSlots:slots},inherited]) {
    assert.equal(prepare([], 'unknown request', [...definitions,bad]).kind,'invalid');
    assert.equal(prepare([], 'find booking', [...definitions,bad]).kind,'invalid');
  }
  assert.equal(invoked,false);
});

test('fact preparation refuses accessor and inherited candidates before exact, unmatched or ambiguous decisions', () => {
  let reads = 0;
  const candidate = fact();
  const getter = {...candidate};
  Object.defineProperty(getter, 'companyId', {enumerable: true, get() {reads++; return 'c1';}});
  const arrayGetter = [];
  Object.defineProperty(arrayGetter, '0', {enumerable: true, get() {reads++; return candidate;}});
  const ambiguous = [...definitions, {name:'other.read', aliases:['find booking'], requiredSlots:[]}];
  for (const bad of [[getter], arrayGetter, Array(1), [Object.create(candidate)], [{...candidate, unexpected:true}]]) {
    assert.equal(prepare(bad).kind, 'invalid');
    assert.equal(prepare(bad, 'unknown request').kind, 'invalid');
    assert.equal(prepare(bad, 'find booking', ambiguous).kind, 'invalid');
  }
  assert.equal(reads, 0);
  assert.equal(prepare([Object.assign(Object.create(null), candidate)]).kind, 'prepared');
});
