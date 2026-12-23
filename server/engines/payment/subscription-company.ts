'use strict';
/**
 * Which business a paid subscription belongs to (issue #707, for the #1089 entitlement).
 *
 * Subscriptions are kept per user, but AI access is decided per business: the paid-plan entitlement reads a
 * subscription only when its company_id is the business asking. This module is the writer side of that rule.
 * A subscription is bound only to a business the buyer owns right now (user_company_memberships role 'owner',
 * active account that is not deleted). Anything else binds nothing, so the business gets no paid AI rather
 * than another business's plan.
 *
 * Also reads Stripe's subscription period and invoice subscription in the shapes of both the current API
 * (2025-03-31.basil and later, which this app pins as 2025-10-29.clover: the period lives on subscription
 * items and an invoice names its subscription under parent.subscription_details) and older versions.
 */

export interface CompanyQuery {
  query(text: string, values: readonly unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

const COMPANY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isCompanyUuid(value: unknown): value is string {
  return typeof value === 'string' && COMPANY_ID.test(value);
}

const OWNED_COMPANIES_SQL = `SELECT m.company_id::text AS company_id
  FROM public.user_company_memberships m
  JOIN public.users u ON u.id = m.user_id AND u.is_active = true AND u.is_deleted = false
 WHERE m.user_id = $1 AND m.role = 'owner'
 ORDER BY m.company_id`;

/**
 * Every business the user owns right now. Empty on any error.
 * Takes the owner pool (through membership-service), not a withTenant() client: the restricted tenant role has no
 * grant on users or user_company_memberships on a migrated database (0031 grants company tables only), so inside
 * a tenant transaction this read fails and every owner would be refused. The paid-plan entitlement reads the same
 * tables through the owner pool. The company being checked is still the one from the signed-in token.
 */
export async function ownedCompanyIds(db: CompanyQuery, userId: string): Promise<string[]> {
  if (typeof userId !== 'string' || !userId) return [];
  try {
    const result = await db.query(OWNED_COMPANIES_SQL, [userId]);
    return result.rows.map((row) => row.company_id).filter(isCompanyUuid);
  } catch {
    return [];
  }
}

/** True only when the user owns that business right now. */
export async function ownsCompany(db: CompanyQuery, userId: string, companyId: unknown): Promise<boolean> {
  if (!isCompanyUuid(companyId)) return false;
  const owned = await ownedCompanyIds(db, userId);
  return owned.some((id) => id.toLowerCase() === companyId.toLowerCase());
}

/**
 * The business a subscription should belong to. With a requested company (from checkout metadata), that company
 * only if the user still owns it. Without one (an older checkout, or an admin plan switch), the user's only owned
 * business; none when they own zero or several, because guessing could hand one business another's plan.
 */
export async function resolveSubscriptionCompany(db: CompanyQuery, userId: string, requested?: unknown): Promise<string | null> {
  if (requested !== undefined && requested !== null && requested !== '') {
    return (await ownsCompany(db, userId, requested)) ? String(requested).toLowerCase() : null;
  }
  const owned = await ownedCompanyIds(db, userId);
  return owned.length === 1 ? owned[0].toLowerCase() : null;
}

/**
 * One active plan per business (#707). The paid-AI check refuses a business with two live plans, so checkout must not
 * create a second one. True when the business has a live subscription that isn't the buyer's own app plan (another
 * owner's, or a plugin-bought plan, which only its own billing may change), or an unfinished plugin checkout. The
 * buyer's own app plan is replaced by a new checkout, as before. Fails closed: an error reads as "has a plan".
 */
export async function hasOtherActivePlan(db: CompanyQuery, companyId: string, userId: string): Promise<boolean> {
  if (!isCompanyUuid(companyId) || typeof userId !== 'string' || !userId) return true;
  try {
    const result = await db.query(OTHER_ACTIVE_PLAN_SQL, [companyId, userId]);
    return result.rows.length > 0;
  } catch {
    return true;
  }
}

export const OTHER_ACTIVE_PLAN_SQL = `SELECT 1
  FROM public.user_subscriptions s
  LEFT JOIN public.plans p ON p.id = s.plan_id
 WHERE s.company_id = $1::uuid
   AND s.status IN ('active','past_due','trialing','incomplete','unpaid')
   AND s.current_period_end > now()
   AND (s.user_id <> $2 OR (p.features -> 'titan_zero_commercial' ->> 'origin') = 'plugin')
UNION ALL
SELECT 1 FROM public.tzfd_plugin_checkout_intents i
 WHERE i.company_id = $1::uuid AND i.state IN ('pending','ready')
 LIMIT 1`;

/** Sets or clears the business on one subscription row. */
export async function bindSubscriptionCompany(db: CompanyQuery, subscriptionId: string, companyId: string | null): Promise<void> {
  await db.query(
    `UPDATE public.user_subscriptions SET company_id = $2::uuid, updated_at = now() WHERE id = $1`,
    [subscriptionId, companyId],
  );
}

type UnixSeconds = number;
function seconds(value: unknown): UnixSeconds | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * The current billing period of a Stripe subscription, or null when Stripe gave none. Current API versions keep
 * it on each subscription item; older ones on the subscription. Never invents a period.
 */
export function stripeSubscriptionPeriod(subscription: unknown): { start: Date; end: Date } | null {
  if (!subscription || typeof subscription !== 'object') return null;
  const sub = subscription as Record<string, any>;
  let start = seconds(sub.current_period_start);
  let end = seconds(sub.current_period_end);
  if (start === null || end === null) {
    const items: unknown[] = Array.isArray(sub.items?.data) ? sub.items.data : [];
    for (const item of items) {
      const s = seconds((item as Record<string, unknown>)?.current_period_start);
      const e = seconds((item as Record<string, unknown>)?.current_period_end);
      if (s === null || e === null) continue;
      start = start === null ? s : Math.min(start, s);
      end = end === null ? e : Math.max(end, e);
    }
  }
  if (start === null || end === null || end <= start) return null;
  return { start: new Date(start * 1000), end: new Date(end * 1000) };
}

function idOf(value: unknown): string | null {
  if (typeof value === 'string' && value) return value;
  if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') return (value as { id: string }).id;
  return null;
}

/** The subscription an invoice belongs to, in current (parent.subscription_details) or older (subscription) shape. */
export function stripeInvoiceSubscriptionId(invoice: unknown): string | null {
  if (!invoice || typeof invoice !== 'object') return null;
  const inv = invoice as Record<string, any>;
  return idOf(inv.parent?.subscription_details?.subscription) ?? idOf(inv.subscription);
}

/** Payment intent for an invoice in either the current payments collection or the older top-level field. */
export function stripeInvoicePaymentIntentId(invoice: unknown): string | null {
  if (!invoice || typeof invoice !== 'object') return null;
  const inv = invoice as Record<string, unknown>;
  const direct = idOf(inv.payment_intent);
  if (direct) return direct;

  const payments = inv.payments;
  if (!payments || typeof payments !== 'object') return null;
  const data = (payments as { data?: unknown }).data;
  if (!Array.isArray(data)) return null;
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue;
    const payment = (raw as Record<string, unknown>).payment;
    if (!payment || typeof payment !== 'object') continue;
    const paymentIntentId = idOf((payment as Record<string, unknown>).payment_intent);
    if (paymentIntentId) return paymentIntentId;
  }
  return null;
}

export interface LockPool {
  connect(): Promise<{ query(text: string, values?: readonly unknown[]): Promise<unknown>; release(): void }>;
}

/**
 * Runs one Stripe payment event at a time per key (a checkout session or an invoice). Stripe redelivers events and
 * the payment-result page verifies the same session, so two copies can arrive together; without this both could
 * record the payment. Holds a PostgreSQL session advisory lock on one pooled connection for the duration.
 */
export async function withPaymentEventLock<T>(db: LockPool, key: string, fn: () => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [`stripe-payment-event:${key}`]);
    try {
      return await fn();
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [`stripe-payment-event:${key}`]);
    }
  } finally {
    client.release();
  }
}

/** Who last set a business's Front Desk plan level when the payment did it, so a cancellation only undoes its own. */
export const FRONT_DESK_LEVEL_SETTER = 'stripe-subscription';

/**
 * Keeps the Front Desk plugin's plan level in step with the business's paid subscription (#707, #477), so a paired
 * WordPress site sees and uses the plan the owner bought. The level comes only from the plan's commercial tier
 * (plans.features.titan_zero_commercial.tier, 'assistant' or 'agent_team', the catalogue field of the #1089 work).
 * Checkout, renewal, a plan change and the admin's manual plan switch all call this, so an upgrade or downgrade
 * reaches the plugin straight away. A plan without a tier returns a payment-set level to free. A platform admin can
 * still set the level by hand, and neither a lapse nor a plan without a tier lowers that manual level.
 * When the subscription stops being paid, the level returns to free only if a payment set it, never over an
 * admin's manual level (the pilot fallback). Paid plugin requests also check the live subscription on every call,
 * so this level is what the plugin is told, not what lets it spend.
 */
export async function syncFrontDeskPlanLevel(db: CompanyQuery, companyId: string | null | undefined, planId: string | null | undefined, paid: boolean): Promise<void> {
  if (!isCompanyUuid(companyId)) return;
  const backToFree = () => db.query(
    `UPDATE public.tzfd_company_plans SET plan_level = 'free', updated_by = $2, updated_at = now()
      WHERE company_id = $1::uuid AND updated_by = $2`,
    [companyId, FRONT_DESK_LEVEL_SETTER],
  );
  if (!paid) {
    await backToFree();
    return;
  }
  if (typeof planId !== 'string' || !planId) return;
  const result = await db.query(
    `SELECT features -> 'titan_zero_commercial' ->> 'tier' AS tier FROM public.plans WHERE id = $1 AND is_active = true`,
    [planId],
  );
  const tier = result.rows[0]?.tier;
  // A paid plan without a Titan Zero tier (or one no longer on sale) gives the plugin nothing, so a level an earlier
  // payment set must not outlive the plan that paid for it. An admin's manual level is still left alone.
  if (tier !== 'assistant' && tier !== 'agent_team') {
    await backToFree();
    return;
  }
  await db.query(
    `INSERT INTO public.tzfd_company_plans (company_id, plan_level, updated_by, updated_at) VALUES ($1::uuid, $2, $3, now())
     ON CONFLICT (company_id) DO UPDATE SET plan_level = EXCLUDED.plan_level, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [companyId, tier, FRONT_DESK_LEVEL_SETTER],
  );
}
