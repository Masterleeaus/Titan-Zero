import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseBestAction } from '../../server/intelligence/best-action.ts';
const scope = { companyId: 'c1', subjectId: 'job-1', revision: 'r1' };
const candidate = (optionId, score, eligibility = 'eligible') => ({ optionId, score, eligibility, confidence: 0.9, coverage: 0.9 });
const ranking = candidates => ({ ...scope, observedAt: 100, expiresAt: 200, candidates });
const thresholds = { confidence: 0.7, coverage: 0.8, margin: 0.05 };
const decide = candidates => chooseBestAction(scope, ranking(candidates), thresholds, 120);
test('only eligible candidates rank; result is immutable and non-authorizing', () => {
  const candidates = [candidate('blocked', 1, 'blocked'), candidate('unknown', 0.99, 'unknown'), candidate('b', 0.6), candidate('a', 0.8)];
  const expected = { status: 'recommend', optionId: 'a', reasons: [], authorityEffect: 'none' };
  assert.deepEqual(decide(candidates), expected);
  assert.deepEqual(decide([...candidates].reverse()), expected);
  assert.ok(Object.isFrozen(decide(candidates)) && Object.isFrozen(decide(candidates).reasons));
});
test('ties, close margins and weak evidence abstain', () => {
  assert.deepEqual(decide([candidate('a', 0.8), candidate('b', 0.8)]).reasons, ['insufficient_margin']);
  assert.equal(decide([candidate('a', 0.8), candidate('b', 0.78)]).status, 'abstain');
  assert.deepEqual(decide([{ ...candidate('a', 0.9), confidence: 0.2, coverage: 0.1 }, candidate('b', 0.6)]).reasons, ['insufficient_confidence', 'insufficient_coverage']);
  assert.equal(decide([candidate('a', 0.8, 'unknown')]).optionId, null);
});
test('wrong scope, expired and future evidence never recommend', () => {
  for (const field of Object.keys(scope)) assert.equal(chooseBestAction(scope, { ...ranking([candidate('a', 0.8)]), [field]: 'other' }, thresholds, 120).status, 'abstain');
  for (const now of [99, 200, 300101]) assert.equal(chooseBestAction(scope, ranking([candidate('a', 0.8)]), thresholds, now).status, 'abstain');
  assert.equal(chooseBestAction(scope, { ...ranking([candidate('a', 0.8)]), expiresAt: 999999 }, thresholds, 300101).status, 'abstain');
});
test('malformed ranking and thresholds fail closed', () => {
  for (const c of [candidate('a', NaN), candidate('a', Infinity), candidate('a', 2), candidate('a', 0.8, 'maybe')]) assert.equal(decide([c]).status, 'abstain');
  assert.equal(decide([candidate('a', 0.8), candidate('a', 0.6)]).status, 'abstain');
  assert.equal(decide(Array.from({ length: 101 }, (_, i) => candidate(`a${i}`, 0.8))).status, 'abstain');
  assert.equal(chooseBestAction(scope, ranking([candidate('a', 0.8)]), { ...thresholds, margin: 0 }, 120).status, 'abstain');
});

test('ranked evidence is closed data, not inherited fields, getters or sparse entries', () => {
  let reads = 0;
  const valid = candidate('a', 0.8);
  const bad = {...valid};
  Object.defineProperty(bad, 'score', {enumerable:true, get(){reads++;return 0.8;}});
  const array = [];
  Object.defineProperty(array, '0', {enumerable:true,get(){reads++;return valid;}});
  const badScope = {...scope};
  Object.defineProperty(badScope, 'companyId', {enumerable:true,get(){reads++;return 'c1';}});
  const badRanking = ranking([valid]);
  Object.defineProperty(badRanking, 'candidates', {enumerable:true,get(){reads++;return [valid];}});
  const badThresholds = {...thresholds};
  Object.defineProperty(badThresholds, 'margin', {enumerable:true,get(){reads++;return 0.05;}});
  const malformed = [
    [badScope, ranking([valid]), thresholds],
    [scope, badRanking, thresholds],
    [scope, ranking([valid]), badThresholds],
    ...[[bad], array, Array(1), [Object.create(valid)], [{...valid, extra:true}], [{...valid, [Symbol('extra')]:1}]].map(c => [scope,ranking(c),thresholds]),
    [Object.create(scope),ranking([valid]),thresholds],
    [scope,{...ranking([valid]),extra:true},thresholds],
  ];
  for (const [s,r,t] of malformed) assert.deepEqual(chooseBestAction(s,r,t,120).reasons,['invalid_ranking']);
  assert.equal(reads,0);
  assert.equal(decide([Object.assign(Object.create(null),valid)]).optionId,'a');
  assert.equal(decide(Object.freeze([Object.freeze(valid)])).optionId,'a');
});

test('independent malformed array metadata must fail closed',()=>{
 const a=[candidate('a',0.8)];a.extra=true;
 class UnexpectedArray extends Array{};const b=new UnexpectedArray(candidate('a',0.8));
 let reads=0;
 const extraGetter=[candidate('a',0.8)];
 Object.defineProperty(extraGetter,'extra',{get(){reads++;return 1;}});
 const symbolArray=[candidate('a',0.8)];symbolArray[Symbol('extra')]=1;
 const proxied=new Proxy([candidate('a',0.8)],{get(){reads++;throw Error('array getter');},getPrototypeOf(){reads++;throw Error('array prototype');}});
 const proxiedCandidate=new Proxy(candidate('a',0.8),{getPrototypeOf(){reads++;throw Error('record prototype');}});
 const results=[a,b,extraGetter,symbolArray,proxied,[proxiedCandidate]].map(items=>decide(items).status);
 assert.deepEqual(results,Array(6).fill('abstain'));assert.equal(reads,0);
 assert.equal(decide(Object.freeze([Object.freeze(candidate('a',0.8))])).optionId,'a');
});
