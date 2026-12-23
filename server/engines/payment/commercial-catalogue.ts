'use strict';
/**
 * Titan Zero commercial plan catalogue for admin plan management (#707).
 *
 * The paid-AI reader (server/workforce/runtime/commercial-entitlement.ts, #1089) grants a business its plan only when
 * the plan carries features.titan_zero_commercial with the exact catalogue version, a tier, an AI funding mode, an
 * origin and currency AUD. Admins set that through a typed `commercial` input, never as raw JSON, and only for a plan
 * that matches the owner-approved catalogue, checked before any payment gateway is called.
 *
 * Approved prices (Jason, 20 December 2026): Assistant A$99 a month, or A$79 with the customer's own AI key; Agent
 * Teams A$249, or A$199 with their own key. Monthly only: no annual or founding prices are approved.
 */
import { COMMERCIAL_CATALOGUE_VERSION, type AiFunding, type CommercialOrigin, type CommercialTier } from '../../workforce/runtime/commercial-entitlement.ts';

export const COMMERCIAL_FEATURE_KEY = 'titan_zero_commercial';
export const COMMERCIAL_CURRENCY = 'AUD';

/** Monthly price in whole Australian dollars, by tier and AI funding. */
export const APPROVED_MONTHLY_AUD: Readonly<Record<CommercialTier, Readonly<Record<AiFunding, number>>>> = Object.freeze({
  assistant: Object.freeze({ managed: 99, byok: 79 }),
  agent_team: Object.freeze({ managed: 249, byok: 199 }),
});

/**
 * Own-key plans can't be sold until customer AI keys can be stored and used (#1089). Until then a BYOK plan may be
 * created and kept ready, but not switched on. Change this only with that work.
 */
export const BYOK_SALES_OPEN = false;

export type CommercialInput = Readonly<{ tier: CommercialTier; funding: AiFunding; origin: CommercialOrigin }>;

export type CommercialMetadata = Readonly<{
  catalogue_version: typeof COMMERCIAL_CATALOGUE_VERSION;
  tier: CommercialTier;
  funding: AiFunding;
  origin: CommercialOrigin;
  currency: typeof COMMERCIAL_CURRENCY;
}>;

type Parsed =
  | { ok: true; kind: 'absent' }
  | { ok: true; kind: 'clear' }
  | { ok: true; kind: 'set'; input: CommercialInput }
  | { ok: false; error: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const TIERS: readonly string[] = ['assistant', 'agent_team'];
const FUNDINGS: readonly string[] = ['managed', 'byok'];
const ORIGINS: readonly string[] = ['native', 'plugin'];

/** Reads the admin's `commercial` field: absent, null to remove it, or exactly {tier, funding, origin}. */
export function parseCommercialInput(value: unknown): Parsed {
  if (value === undefined) return { ok: true, kind: 'absent' };
  if (value === null) return { ok: true, kind: 'clear' };
  if (!isRecord(value)) return { ok: false, error: 'commercial must be an object with tier, funding and origin' };
  const keys = Object.keys(value);
  if (keys.length !== 3 || !keys.every((k) => k === 'tier' || k === 'funding' || k === 'origin')) {
    return { ok: false, error: 'commercial takes exactly tier, funding and origin' };
  }
  const { tier, funding, origin } = value;
  if (typeof tier !== 'string' || !TIERS.includes(tier)) return { ok: false, error: 'commercial.tier must be assistant or agent_team' };
  if (typeof funding !== 'string' || !FUNDINGS.includes(funding)) return { ok: false, error: 'commercial.funding must be managed or byok' };
  if (typeof origin !== 'string' || !ORIGINS.includes(origin)) return { ok: false, error: 'commercial.origin must be native or plugin' };
  return { ok: true, kind: 'set', input: Object.freeze({ tier: tier as CommercialTier, funding: funding as AiFunding, origin: origin as CommercialOrigin }) };
}

export function commercialMetadata(input: CommercialInput): CommercialMetadata {
  return Object.freeze({
    catalogue_version: COMMERCIAL_CATALOGUE_VERSION,
    tier: input.tier,
    funding: input.funding,
    origin: input.origin,
    currency: COMMERCIAL_CURRENCY,
  });
}

/** The commercial tier a stored plan carries, read as strictly as the entitlement reader does; null otherwise. */
export function readCommercialInput(features: unknown): CommercialInput | null {
  if (!isRecord(features)) return null;
  const meta = features[COMMERCIAL_FEATURE_KEY];
  if (!isRecord(meta) || meta.catalogue_version !== COMMERCIAL_CATALOGUE_VERSION || meta.currency !== COMMERCIAL_CURRENCY) return null;
  const parsed = parseCommercialInput({ tier: meta.tier, funding: meta.funding, origin: meta.origin });
  return parsed.ok && parsed.kind === 'set' ? parsed.input : null;
}

/** True when a raw features object tries to set the commercial key itself, which only the typed input may do. */
export function featuresSetCommercialKey(features: unknown): boolean {
  return isRecord(features) && Object.prototype.hasOwnProperty.call(features, COMMERCIAL_FEATURE_KEY);
}

/** The plan's features with the commercial key set from the input, or removed; every other key kept as it was. */
export function mergeCommercialFeatures(existing: unknown, input: CommercialInput | null): Record<string, unknown> | null {
  const base: Record<string, unknown> = isRecord(existing) ? { ...existing } : {};
  delete base[COMMERCIAL_FEATURE_KEY];
  if (input) base[COMMERCIAL_FEATURE_KEY] = commercialMetadata(input);
  return Object.keys(base).length > 0 ? base : null;
}

function amount(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value));
  return Number.isFinite(n) ? n : NaN;
}

export interface CommercialPlanShape {
  name: unknown;
  monthlyPrice: unknown;
  yearlyPrice: unknown;
  isActive: unknown;
  /** Prices for gateways other than Stripe (Razorpay, PayPal, Paystack, MercadoPago). */
  otherGatewayPrices: readonly unknown[];
}

/**
 * Why a plan can't carry this commercial tier, or null when it can. Run it on the plan as it will be saved, before
 * any gateway call. `stripeCurrency` is the configured Stripe currency, or null when it couldn't be read.
 */
export function commercialPlanProblem(plan: CommercialPlanShape, input: CommercialInput, stripeCurrency: string | null): string | null {
  if (typeof plan.name === 'string' && plan.name.trim().toLowerCase() === 'free') return 'The free plan cannot be a Titan Zero paid plan';
  const approved = APPROVED_MONTHLY_AUD[input.tier][input.funding];
  const monthly = amount(plan.monthlyPrice);
  if (monthly === null || Number.isNaN(monthly) || Math.round(monthly * 100) !== approved * 100) {
    return `The approved monthly price for this plan is A$${approved}`;
  }
  const yearly = amount(plan.yearlyPrice);
  if (yearly !== null && !(yearly === 0)) return 'Titan Zero plans have no approved yearly price yet; leave it empty';
  if (plan.otherGatewayPrices.some((p) => { const n = amount(p); return n !== null && n !== 0; })) {
    return 'Titan Zero plans are sold in AUD through Stripe only; clear the other gateway prices';
  }
  if (stripeCurrency === null) return 'The Stripe currency setting could not be read, so the plan was not saved';
  if (stripeCurrency.trim().toUpperCase() !== COMMERCIAL_CURRENCY) return `Titan Zero plans are priced in AUD, but Stripe is set to ${stripeCurrency.trim().toUpperCase()}`;
  if (input.funding === 'byok' && plan.isActive === true && !BYOK_SALES_OPEN) {
    return 'Own-key plans stay inactive until customers can add their own AI key (#1089)';
  }
  return null;
}

export interface CommercialChangeArgs {
  /** The raw request body: its `commercial` and `features` fields are read here. */
  body: unknown;
  /** The plan as it will be saved (for an edit: the stored plan with the edit applied). */
  saved: CommercialPlanShape;
  /** The stored plan's features for an edit; undefined when creating. */
  existingFeatures?: unknown;
  stripeCurrency: string | null;
}

/**
 * Decides an admin create or edit of a plan's commercial tier. Returns the features to save (undefined: leave them
 * as they are) or why the change is refused. An edit that doesn't mention the tier still has to keep a commercial
 * plan inside the catalogue, so changing its price away from the approved one is refused too.
 */
export function resolveCommercialChange(args: CommercialChangeArgs): { ok: true; features?: Record<string, unknown> | null } | { ok: false; error: string } {
  const body = isRecord(args.body) ? args.body : {};
  if (featuresSetCommercialKey(body.features)) {
    return { ok: false, error: 'Set the Titan Zero plan with the commercial field, not inside features' };
  }
  const parsed = parseCommercialInput(body.commercial);
  if (!parsed.ok) return parsed;
  const stored = readCommercialInput(args.existingFeatures);
  const input = parsed.kind === 'set' ? parsed.input : parsed.kind === 'clear' ? null : stored;
  if (input) {
    const problem = commercialPlanProblem(args.saved, input, args.stripeCurrency);
    if (problem) return { ok: false, error: problem };
  }
  const featuresGiven = Object.prototype.hasOwnProperty.call(body, 'features');
  if (parsed.kind === 'absent' && !featuresGiven) return { ok: true };
  const base = featuresGiven ? body.features : args.existingFeatures;
  return { ok: true, features: mergeCommercialFeatures(base, input) };
}
