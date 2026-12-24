/** Read-only native Stripe subscription checkout admission preflight.
 * Shares the existing company/payer billing locks, re-reads after waits and
 * returns no provider credential. This is NOT a durable checkout reservation:
 * two brand-new sessions remain a separate pre-live admission requirement.
 */
import type { Pool } from 'pg';
import { APPROVED_MONTHLY_AUD, BYOK_SALES_OPEN, featuresSetCommercialKey, readCommercialInput } from './commercial-catalogue.ts';
import { isCompanyUuid } from './subscription-company.ts';

type Period = 'monthly'|'yearly';
export type NativeStripePreflight = Readonly<{companyId:string;planId:string;billingPeriod:Period;priceId:string;commercial:boolean;planFingerprint:string}>;
export class NativeStripePreflightError extends Error {
  constructor(readonly status:number,readonly code:string){super(code);}
}
function refuse(status:number,code:string):never{throw new NativeStripePreflightError(status,code);}
const identifier=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,254}$/.test(value);
const stripePrice=(value:unknown,commercial:boolean):value is string=>typeof value==='string'&&(commercial?/^price_[A-Za-z0-9_]+$/:/^(?:price|plan)_[A-Za-z0-9_]+$/).test(value);

export async function preflightNativeStripeCheckout(pool:Pool,co:unknown,actor:unknown,planId:unknown,period:unknown):Promise<NativeStripePreflight>{
  if(!isCompanyUuid(co)||!identifier(actor))refuse(403,'owner_required');
  if(!identifier(planId)||!(period==='monthly'||period==='yearly'))refuse(400,'invalid_subscription_request');
  const companyId=co.toLowerCase();
  const db=await pool.connect();
  try{
    await db.query('BEGIN');
    // Same locks as plugin checkout; do not hold a membership row lock while waiting for them.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,710))',[companyId]);
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,711))',[actor]);
    const role=await db.query(`SELECT m.role FROM public.user_company_memberships m JOIN public.users u ON u.id=m.user_id
      WHERE m.company_id=$1::uuid AND m.user_id=$2 AND m.role='owner' AND u.is_active=true AND u.is_deleted=false FOR SHARE OF m,u`,[companyId,actor]);
    if(role.rows.length!==1||role.rows[0].role!=='owner')refuse(403,'owner_required');
    const {rows}=await db.query(`SELECT id,name,is_active,features,monthly_price,yearly_price,stripe_monthly_price_id,stripe_yearly_price_id
      FROM public.plans WHERE id=$1 FOR SHARE`,[planId]);
    if(rows.length!==1)refuse(404,'plan_not_found');
    const plan=rows[0];
    if(plan.is_active!==true)refuse(409,'plan_unavailable');
    const commercial=readCommercialInput(plan.features);
    if(featuresSetCommercialKey(plan.features)&&!commercial)refuse(409,'plan_unavailable');
    if(commercial?.origin==='plugin')refuse(409,'plugin_billing_required');
    if(commercial&&(period!=='monthly'||(commercial.funding==='byok'&&!BYOK_SALES_OPEN)||
      Number(plan.monthly_price)!==APPROVED_MONTHLY_AUD[commercial.tier][commercial.funding]||Number(plan.yearly_price??0)!==0))refuse(409,'plan_unavailable');
    const price=period==='monthly'?plan.stripe_monthly_price_id:plan.stripe_yearly_price_id;
    const amount=Number(period==='monthly'?plan.monthly_price:plan.yearly_price);
    if(!stripePrice(price,!!commercial)||!Number.isFinite(amount)||amount<=0||String(plan.name).trim().toLowerCase()==='free')refuse(400,'stripe_price_unavailable');
    // Do not fund a second paid subscription for the company OR payer. A known
    // zero-price Free record is not a paid subscription; unknown plans fail closed.
    // Nonterminal billing status stays blocked even when a period timestamp is stale.
    const existing=await db.query(`SELECT 1 FROM public.user_subscriptions s LEFT JOIN public.plans p ON p.id=s.plan_id
      WHERE (s.company_id=$1::uuid OR s.user_id=$2) AND s.status IN ('active','past_due','trialing','incomplete','unpaid')
      AND NOT COALESCE(lower(p.name)='free' AND p.monthly_price=0 AND COALESCE(p.yearly_price,0)=0,false)
      LIMIT 1`,[companyId,actor]);
    if(existing.rows.length)refuse(409,'existing_subscription');
    const pending=await db.query(`SELECT 1 FROM public.tzfd_plugin_checkout_intents i
      LEFT JOIN public.payment_transactions t ON t.gateway_subscription_id=i.stripe_subscription_id AND t.company_id=i.company_id
      WHERE (i.company_id=$1::uuid OR i.actor_id=$2)
      AND (i.state IN ('pending','ready','blocked') OR t.status IN ('refunded','disputed')) LIMIT 1`,[companyId,actor]);
    if(pending.rows.length)refuse(409,'checkout_review_required');
    await db.query('COMMIT');
    return Object.freeze({companyId,planId,billingPeriod:period,priceId:price,commercial:!!commercial,planFingerprint:JSON.stringify([amount,commercial?.tier??null,commercial?.funding??null,commercial?.origin??null])});
  }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
}
