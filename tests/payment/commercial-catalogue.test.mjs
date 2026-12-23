// Issue #707: the Titan Zero plan catalogue checks that admin plan create, edit and Stripe sync run before any
// gateway call. Approved prices: Jason, 20 December 2026.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APPROVED_MONTHLY_AUD, BYOK_SALES_OPEN, commercialPlanProblem, mergeCommercialFeatures, parseCommercialInput,
  readCommercialInput, resolveCommercialChange,
} from '../../server/engines/payment/commercial-catalogue.ts';
import { decodeCommercialGrant } from '../../server/workforce/runtime/commercial-entitlement.ts';

const assistant = { tier: 'assistant', funding: 'managed', origin: 'native' };
const shape = (extra = {}) => ({ name: 'assistant', monthlyPrice: '99.00', yearlyPrice: null, isActive: true, otherGatewayPrices: [null, 0], ...extra });

test('the approved prices are the owner decision of 20 December 2026', () => {
  assert.deepEqual(APPROVED_MONTHLY_AUD, { assistant: { managed: 99, byok: 79 }, agent_team: { managed: 249, byok: 199 } });
  assert.equal(BYOK_SALES_OPEN, false);
});

test('the commercial input is absent, null to remove, or exactly tier, funding and origin', () => {
  assert.deepEqual(parseCommercialInput(undefined), { ok: true, kind: 'absent' });
  assert.deepEqual(parseCommercialInput(null), { ok: true, kind: 'clear' });
  assert.equal(parseCommercialInput(assistant).kind, 'set');
  for (const bad of ['assistant', [], { ...assistant, currency: 'USD' }, { tier: 'assistant', funding: 'managed' },
    { ...assistant, tier: 'gold' }, { ...assistant, funding: 'free' }, { ...assistant, origin: 'wordpress' }]) {
    assert.equal(parseCommercialInput(bad).ok, false, JSON.stringify(bad));
  }
});

test('a plan matching the catalogue passes, and every mismatch says why', () => {
  assert.equal(commercialPlanProblem(shape(), assistant, 'AUD'), null);
  assert.equal(commercialPlanProblem(shape({ monthlyPrice: 249 }), { ...assistant, tier: 'agent_team' }, 'aud'), null);
  assert.match(commercialPlanProblem(shape({ monthlyPrice: '98.99' }), assistant, 'AUD'), /A\$99/);
  assert.match(commercialPlanProblem(shape({ monthlyPrice: null }), assistant, 'AUD'), /A\$99/);
  assert.match(commercialPlanProblem(shape({ yearlyPrice: 990 }), assistant, 'AUD'), /yearly/);
  assert.match(commercialPlanProblem(shape({ otherGatewayPrices: [5000] }), assistant, 'AUD'), /Stripe only/);
  assert.match(commercialPlanProblem(shape({ name: 'Free' }), assistant, 'AUD'), /free plan/);
  assert.match(commercialPlanProblem(shape(), assistant, 'USD'), /AUD.*USD/);
  assert.match(commercialPlanProblem(shape(), assistant, null), /could not be read/);
  assert.match(commercialPlanProblem(shape({ monthlyPrice: 79 }), { ...assistant, funding: 'byok' }, 'AUD'), /own AI key/);
  assert.equal(commercialPlanProblem(shape({ monthlyPrice: 79, isActive: false }), { ...assistant, funding: 'byok' }, 'AUD'), null);
});

test('saved metadata is exactly what the paid-AI reader accepts', () => {
  const features = mergeCommercialFeatures({ badge: 'popular' }, assistant);
  assert.equal(features.badge, 'popular');
  const company = '11111111-1111-4111-8111-111111111111';
  const grant = decodeCommercialGrant(company, [{ company_id: company, subscription_id: 's1', plan_id: 'p1', features }]);
  assert.deepEqual({ tier: grant.tier, funding: grant.funding, origin: grant.origin, currency: grant.currency }, { tier: 'assistant', funding: 'managed', origin: 'native', currency: 'AUD' });
  assert.deepEqual(readCommercialInput(features), assistant);
  assert.equal(mergeCommercialFeatures({ titan_zero_commercial: {} }, null), null);
});

test('an edit keeps the stored tier, refuses raw commercial JSON, and leaves features alone when untouched', () => {
  const existingFeatures = mergeCommercialFeatures({ badge: 'new' }, assistant);
  assert.deepEqual(resolveCommercialChange({ body: { description: 'x' }, saved: shape(), existingFeatures, stripeCurrency: 'AUD' }), { ok: true });
  const keep = resolveCommercialChange({ body: { features: { badge: 'popular' } }, saved: shape(), existingFeatures, stripeCurrency: 'AUD' });
  assert.equal(keep.ok, true);
  assert.equal(keep.features.titan_zero_commercial.tier, 'assistant');
  assert.equal(keep.features.badge, 'popular');
  assert.equal(resolveCommercialChange({ body: { monthlyPrice: 120 }, saved: shape({ monthlyPrice: 120 }), existingFeatures, stripeCurrency: 'AUD' }).ok, false);
  const raw = resolveCommercialChange({ body: { features: { titan_zero_commercial: {} } }, saved: shape(), stripeCurrency: 'AUD' });
  assert.equal(raw.ok, false);
  const ordinary = resolveCommercialChange({ body: { name: 'pro' }, saved: shape({ monthlyPrice: 29 }), stripeCurrency: 'USD' });
  assert.deepEqual(ordinary, { ok: true }, 'an ordinary plan is not checked against the catalogue');
});
