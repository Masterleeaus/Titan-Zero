/** #707: the five-segment price/term/capability catalogue has not been approved for sale.
 * This boundary is only admission for NEW SaaS subscriptions or ambiguous plan changes.
 * Never cancel an existing contract, change its grants, block receipts/webhooks or prevent service invoice payments.
 * No runtime/env flag can reopen an unapproved catalogue; a reviewed versioned sale policy must replace this hold.
 */
import type { RequestHandler } from 'express';

export const STRIPE_CHECKOUT_PATH = '/api/stripe/create-checkout-session';
export const SUBSCRIPTION_NEW_SALE_PATHS = Object.freeze([
  '/api/stripe/plugin-checkout',
  '/api/razorpay/create-subscription',
  '/api/paypal/create-subscription',
  '/api/paystack/initialize-subscription',
  '/api/mercadopago/create-subscription',
] as const);
export const STRIPE_PLAN_CHANGE_PATH = '/api/stripe/change-plan';

export const subscriptionSalesPaused: RequestHandler = (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(503).json({error:'subscription_sales_paused', message:'New subscriptions are not available for purchase.'});
};
export const subscriptionPlanChangePaused: RequestHandler = (_req, res) => {
  // The current change endpoint has no canonical proof that a requested switch is a lower, same-period
  // contract with the same funding and already approved price. Keep the current plan; owner cancel remains available.
  res.setHeader('Cache-Control', 'no-store');
  res.status(503).json({error:'subscription_plan_change_paused', message:'Plan changes are paused. Your existing subscription is unchanged; cancellation remains available.'});
};
export const stripeCheckoutSaleHold: RequestHandler = (req, res, next) => {
  // The same route accepts existing credit purchases, which are unrelated to new subscription sales.
  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body) && req.body.type === 'credits') { next(); return; }
  subscriptionSalesPaused(req, res, next);
};

const zero = (value:unknown):boolean => value === 0 || (typeof value==='string' && /^0(?:\.0+)?$/.test(value));
/** Public and authenticated sale discovery may show the real local Free entry only.
 * Existing subscription, invoices and owner billing-state readers are NOT filtered through this function.
 */
export function publicSubscriptionCatalogue<T>(plans: readonly T[]): T[] {
  if (!Array.isArray(plans)) return [];
  return plans.filter((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const plan = value as Record<string,unknown>;
    const tagged = plan.features && typeof plan.features === 'object' && !Array.isArray(plan.features) && Object.prototype.hasOwnProperty.call(plan.features,'titan_zero_commercial');
    return plan.isActive===true && typeof plan.name==='string' && plan.name.trim().toLowerCase()==='free' && !tagged &&
      zero(plan.monthlyPrice) && (plan.yearlyPrice===null || plan.yearlyPrice===undefined || zero(plan.yearlyPrice));
  });
}
