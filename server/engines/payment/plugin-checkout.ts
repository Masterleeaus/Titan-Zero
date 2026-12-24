/** Owner-scoped plugin-origin BYOK checkout. Separate from generic native billing.
 * Durable intent and exact Stripe metadata/price receipt: one pending checkout per
 * business and payer, no included credits, no cross-company replacement. */
import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {APPROVED_MONTHLY_AUD,readCommercialInput,BYOK_SALES_OPEN} from './commercial-catalogue.ts';
import type {CommercialTier} from '../../workforce/runtime/commercial-entitlement.ts';
import {stripeSubscriptionPeriod,stripeInvoicePaymentIntentId,stripeInvoiceSubscriptionId} from './subscription-company.ts';
import type Stripe from 'stripe';
export const PLUGIN_CHECKOUT_TYPE='titan_zero_plugin_subscription';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EPOCH=/^[0-9]{1,16}(?:\.[0-9]{1,6})?$/;
const ACTOR=/^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,254}$/;
const PRICE=/^price_[A-Za-z0-9_]+$/;
const ID=/^[A-Za-z0-9_]{1,255}$/;
type IntentRow={id:string;actor_id:string;company_id:string;plan_id:string};
export const pluginCheckoutSalesOpen=(env=process.env)=>BYOK_SALES_OPEN&&env.TITAN_ZERO_PLUGIN_CHECKOUT==='on';
export type PluginCheckoutInput={tier:CommercialTier;connectionId:string;pairingRevision:string;expectedMonthlyAud:number;consent:true;requestId:string};
export type PluginCheckoutGateway=Pick<Stripe,'prices'|'checkout'|'subscriptions'|'invoices'|'invoicePayments'|'paymentIntents'>;
export class PluginCheckoutError extends Error{constructor(readonly status:number,readonly code:string){super(code);}}
const bad=(status:number,code:string):never=>{throw new PluginCheckoutError(status,code);};
export function parsePluginCheckout(value:unknown):PluginCheckoutInput|null{
 if(!value||Object.getPrototypeOf(value)!==Object.prototype)return null;
 const v=value as Record<string,unknown>;
 if(Object.keys(v).length!==6||!['assistant','agent_team'].includes(String(v.tier))||typeof v.connectionId!=='string'||!UUID.test(v.connectionId)||typeof v.pairingRevision!=='string'||!EPOCH.test(v.pairingRevision)||typeof v.requestId!=='string'||!UUID.test(v.requestId)||v.consent!==true)return null;
 const tier=v.tier as CommercialTier;
 if(v.expectedMonthlyAud!==APPROVED_MONTHLY_AUD[tier].byok)return null;
 return {tier,connectionId:v.connectionId,pairingRevision:v.pairingRevision,requestId:v.requestId,expectedMonthlyAud:v.expectedMonthlyAud as number,consent:true};
}
function scoped(company:string,actor:string){if(!UUID.test(company)||!ACTOR.test(actor))bad(403,'owner_required');}
function planMatches(row:Record<string,unknown>,tier:CommercialTier){const m=readCommercialInput(row.features);return !!m&&m.tier===tier&&m.origin==='plugin'&&m.funding==='byok'&&row.is_active===true&&Number(row.monthly_price)===APPROVED_MONTHLY_AUD[tier].byok&&!(Number(row.yearly_price??0))&&Number(row.included_credits)===0&&row.use_system_pool===false&&typeof row.stripe_monthly_price_id==='string'&&PRICE.test(row.stripe_monthly_price_id);}
function priceMatches(p:Stripe.Price,id:string,cents:number){return p.id===id&&p.active===true&&p.currency==='aud'&&p.unit_amount===cents&&p.type==='recurring'&&p.recurring?.interval==='month'&&p.recurring.interval_count===1;}
export function createPluginCheckoutService(deps:{pool:Pool;gateway:()=>Promise<PluginCheckoutGateway|null>;salesOpen:()=>boolean;origin:string;customer:(actor:string)=>Promise<string>}){
 const tx=async<T>(work:(db:PoolClient)=>Promise<T>):Promise<T>=>{const db=await deps.pool.connect();try{await db.query('BEGIN');const r=await work(db);await db.query('COMMIT');return r;}catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}};
 const owner=async(db:Pick<Pool,'query'>,co:string,actor:string)=>{scoped(co,actor);const r=await db.query(`SELECT 1 FROM public.user_company_memberships m JOIN public.users u ON u.id=m.user_id WHERE m.company_id=$1::uuid AND m.user_id=$2 AND m.role='owner' AND u.is_active=true AND u.is_deleted=false`,[co,actor]);if(r.rows.length!==1)bad(403,'owner_required');};
 const lock=async(db:Pick<Pool,'query'>,co:string,actor:string)=>{await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,710))',[co]);await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,711))',[actor]);};
 const site=async(db:Pick<Pool,'query'>,co:string,input:Pick<PluginCheckoutInput,'connectionId'|'pairingRevision'|'tier'>)=>{const r=await db.query(`SELECT 1 FROM public.tzfd_site_connections WHERE company_id=$1::uuid AND id=$2::uuid AND status='active' AND paired_at IS NOT NULL AND extract(epoch from paired_at)::text=$3 AND paid_grant_paired_at=paired_at AND paid_assistant_allowed=true AND ($4='assistant' OR paid_team_allowed=true) FOR UPDATE`,[co,input.connectionId,input.pairingRevision,input.tier]);if(r.rows.length!==1)bad(409,'site_consent_required');};
 const plans=async(db:Pick<Pool,'query'>,tier:CommercialTier)=>{const r=await db.query(`SELECT id,features,is_active,monthly_price,yearly_price,included_credits,use_system_pool,stripe_monthly_price_id FROM public.plans WHERE is_active=true AND features->'titan_zero_commercial'->>'origin'='plugin' AND features->'titan_zero_commercial'->>'funding'='byok' AND features->'titan_zero_commercial'->>'tier'=$1 LIMIT 2`,[tier]);return r.rows.length===1&&planMatches(r.rows[0],tier)?r.rows[0]:null;};
 const noCurrent=async(db:Pick<Pool,'query'>,co:string,actor:string)=>{const r=await db.query(`SELECT 1 FROM public.user_subscriptions WHERE (company_id=$1::uuid OR user_id=$2) AND status IN ('active','past_due','trialing','incomplete','unpaid') AND current_period_end>now() LIMIT 1`,[co,actor]);if(r.rows.length)bad(409,'existing_subscription');const review=await db.query(`SELECT 1 FROM public.tzfd_plugin_checkout_intents i LEFT JOIN public.payment_transactions t ON t.gateway_subscription_id=i.stripe_subscription_id AND t.company_id=i.company_id WHERE (i.company_id=$1::uuid OR i.actor_id=$2) AND (i.state='blocked' OR t.status IN ('refunded','disputed')) LIMIT 1`,[co,actor]);if(review.rows.length)bad(409,'payment_review_required');};
 const get=async(db:Pick<Pool,'query'>,id:string)=>{const r=await db.query('SELECT * FROM public.tzfd_plugin_checkout_intents WHERE id=$1::uuid FOR UPDATE',[id]);return r.rows[0];};
 const fields=(r:IntentRow)=>({type:PLUGIN_CHECKOUT_TYPE,pluginIntent:r.id,userId:r.actor_id,companyId:r.company_id,planId:r.plan_id,billingPeriod:'monthly'});
 const matches=(meta:Stripe.Metadata|null|undefined,r:IntentRow)=>!!meta&&Object.entries(fields(r)).every(([k,v])=>meta[k]===v);
 const ensurePluginReceipt=async(intentId:string):Promise<boolean|null>=>{
   const known=await deps.pool.query(`SELECT 1 FROM public.tzfd_plugin_checkout_intents i WHERE i.payment_intent_id=$1 UNION ALL SELECT 1 FROM public.tzfd_plugin_checkout_intents i JOIN public.payment_transactions t ON t.gateway_subscription_id=i.stripe_subscription_id AND t.company_id=i.company_id AND t.user_id=i.actor_id WHERE t.gateway='stripe' AND t.gateway_transaction_id=$1 LIMIT 1`,[intentId]);
   if(!known.rows.length){
    const gateway=await deps.gateway();if(!gateway)return null;
    const payments=await gateway.invoicePayments.list({payment:{type:'payment_intent',payment_intent:intentId},status:'paid',limit:2});
    if(payments.has_more||payments.data.length>1)bad(409,'refund_ambiguous');
    if(!payments.data.length)return null;
    const invoiceId=typeof payments.data[0].invoice==='string'?payments.data[0].invoice:payments.data[0].invoice.id;
    const invoice=await gateway.invoices.retrieve(invoiceId,{expand:['payments']});
    if(invoice.id!==invoiceId||stripeInvoicePaymentIntentId(invoice)!==intentId)bad(409,'refund_unverified');
    const subId=stripeInvoiceSubscriptionId(invoice);if(!subId)return null;
    const sub=await gateway.subscriptions.retrieve(subId);if(sub.metadata?.type!==PLUGIN_CHECKOUT_TYPE)return null;
    // A plugin refund arriving ahead of checkout must retry, never enter the generic user-wide path.
    const reconciled=await service.lifecycle(sub,'payment_succeeded',invoice);
    if(!reconciled?.success)bad(409,'refund_requires_review');
   }
   return true;

 };
 const service={
  async list(co:string,actor:string){await owner(deps.pool,co,actor);const options=[];if(deps.salesOpen()){for(const tier of ['assistant','agent_team'] as const)if(await plans(deps.pool,tier))options.push({tier,monthlyAud:APPROVED_MONTHLY_AUD[tier].byok,funding:'byok',available:true});}const rows=await deps.pool.query(`SELECT id::text AS connection_id,label,extract(epoch from paired_at)::text AS pairing_revision, (paid_grant_paired_at=paired_at AND paid_assistant_allowed) AS assistant,(paid_grant_paired_at=paired_at AND paid_team_allowed AND paid_assistant_allowed) AS team FROM public.tzfd_site_connections WHERE company_id=$1::uuid AND status='active' AND paired_at IS NOT NULL ORDER BY id`,[co]);const current=(await deps.pool.query(`SELECT i.actor_id,i.connection_id::text,i.pairing_revision,s.status,s.cancel_at_period_end,p.features FROM public.tzfd_plugin_checkout_intents i JOIN public.user_subscriptions s ON s.id=i.subscription_id JOIN public.plans p ON p.id=s.plan_id WHERE i.company_id=$1::uuid AND i.state='completed' AND s.status IN ('active','past_due') LIMIT 2`,[co])).rows;const currentTier=current.length===1?readCommercialInput(current[0].features):null;const subscription=currentTier?.origin==='plugin'&&currentTier.funding==='byok'?{tier:currentTier.tier,connectionId:current[0].connection_id,pairingRevision:current[0].pairing_revision,status:current[0].status,originalPayer:current[0].actor_id===actor,cancelAtPeriodEnd:current[0].cancel_at_period_end}:null;const pendingRow=(await deps.pool.query(`SELECT actor_id,connection_id::text,pairing_revision,tier,amount_cents,request_id::text FROM public.tzfd_plugin_checkout_intents WHERE company_id=$1::uuid AND state IN ('pending','ready') LIMIT 2`,[co])).rows;const pending=pendingRow.length===1?{tier:pendingRow[0].tier,connectionId:pendingRow[0].connection_id,pairingRevision:pendingRow[0].pairing_revision,expectedMonthlyAud:pendingRow[0].amount_cents/100,requestId:pendingRow[0].request_id,consent:true}:null;const review=(await deps.pool.query(`SELECT 1 FROM public.tzfd_plugin_checkout_intents i LEFT JOIN public.payment_transactions t ON t.gateway_subscription_id=i.stripe_subscription_id AND t.company_id=i.company_id WHERE i.company_id=$1::uuid AND (i.state='blocked' OR t.status IN ('refunded','disputed')) LIMIT 1`,[co])).rows.length>0;return {companyId:co,actorId:actor,options:deps.salesOpen()?options:[],sites:rows.rows,subscription,pending,pendingOriginalPayer:pendingRow.length===1&&pendingRow[0].actor_id===actor,reviewRequired:review};},
  async create(co:string,actor:string,input:PluginCheckoutInput){if(!parsePluginCheckout(input))bad(400,'invalid_request');if(!deps.salesOpen())bad(503,'sales_closed');const r=await tx(async db=>{await owner(db,co,actor);await lock(db,co,actor);await site(db,co,input);const p=await plans(db,input.tier);if(!p)bad(409,'plan_unavailable');const prior=(await db.query('SELECT * FROM public.tzfd_plugin_checkout_intents WHERE company_id=$1::uuid AND request_id=$2::uuid FOR UPDATE',[co,input.requestId])).rows[0];if(prior){if(prior.actor_id!==actor||prior.connection_id!==input.connectionId||prior.pairing_revision!==input.pairingRevision||prior.tier!==input.tier||prior.plan_id!==p.id||prior.price_id!==p.stripe_monthly_price_id||!['pending','ready'].includes(prior.state))bad(409,'request_conflict');return prior;}await noCurrent(db,co,actor);try{return (await db.query(`INSERT INTO public.tzfd_plugin_checkout_intents(id,company_id,actor_id,connection_id,pairing_revision,request_id,tier,plan_id,price_id,amount_cents) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,[randomUUID(),co,actor,input.connectionId,input.pairingRevision,input.requestId,input.tier,p.id,p.stripe_monthly_price_id,input.expectedMonthlyAud*100])).rows[0];}catch(e){if((e as {code?:string}).code==='23505')bad(409,'checkout_pending');throw e;}});
   const gateway=await deps.gateway();if(!gateway)bad(503,'gateway_unavailable');const price=await gateway.prices.retrieve(r.price_id);if(!priceMatches(price,r.price_id,r.amount_cents))bad(409,'price_unverified');
   const customer=await deps.customer(actor),metadata=fields(r);
   // Repeat live scope after provider readiness, before requesting paid checkout.
   await tx(async db=>{await owner(db,co,actor);await lock(db,co,actor);await site(db,co,input);const latest=await get(db,r.id);if(!latest||!['pending','ready'].includes(latest.state))bad(409,'request_conflict');});
   const session=await gateway.checkout.sessions.create({customer,mode:'subscription',line_items:[{price:r.price_id,quantity:1}],success_url:`${deps.origin}/app/billing?origin=plugin&plugin_checkout=return`,cancel_url:`${deps.origin}/app/billing?origin=plugin&plugin_checkout=cancelled`,metadata,subscription_data:{metadata}},{idempotencyKey:`tzfd-plugin:${r.id}`});
   if(!matches(session.metadata,r)||session.mode!=='subscription'||typeof session.id!=='string'||!ID.test(session.id)||typeof session.url!=='string'||!session.url.startsWith('https://checkout.stripe.com/'))bad(503,'checkout_unverified');
   await tx(async db=>{await owner(db,co,actor);await lock(db,co,actor);await site(db,co,input);const current=await get(db,r.id);if(!current||!['pending','ready'].includes(current.state)||(current.session_id&&current.session_id!==session.id))bad(409,'session_conflict');await db.query("UPDATE public.tzfd_plugin_checkout_intents SET state='ready',session_id=$2,updated_at=now() WHERE id=$1::uuid",[r.id,session.id]);});return {companyId:co,actorId:actor,requestId:input.requestId,sessionId:session.id,url:session.url};
  },
  async expire(co:string,actor:string,input:PluginCheckoutInput){
   if(!parsePluginCheckout(input))bad(400,'invalid_request');
   return tx(async db=>{await owner(db,co,actor);await lock(db,co,actor);
    const r=(await db.query(`SELECT * FROM public.tzfd_plugin_checkout_intents WHERE company_id=$1::uuid AND request_id=$2::uuid FOR UPDATE`,[co,input.requestId])).rows[0];
    if(!r||r.connection_id!==input.connectionId||r.pairing_revision!==input.pairingRevision||r.tier!==input.tier||!r.session_id)bad(409,'checkout_uncertain');
    if(r.state==='expired')return {companyId:co,actorId:actor,requestId:input.requestId,expired:true};
    if(r.state!=='ready')bad(409,'checkout_uncertain');const gateway=await deps.gateway();if(!gateway)bad(503,'gateway_unavailable');
    const session=await gateway.checkout.sessions.retrieve(r.session_id);
    const receipt=session.status==='expired'?session:session.status==='open'?await gateway.checkout.sessions.expire(r.session_id,{},{idempotencyKey:`tzfd-expire:${r.id}`}):null;
    if(!receipt||receipt.id!==r.session_id||receipt.status!=='expired'||!matches(receipt.metadata,r))bad(409,'checkout_uncertain');
    await db.query("UPDATE public.tzfd_plugin_checkout_intents SET state='expired',updated_at=now() WHERE id=$1::uuid",[r.id]);return {companyId:co,actorId:actor,requestId:input.requestId,expired:true};
   });
  },
  async lifecycle(subscription:Stripe.Subscription,kind:'updated'|'deleted'|'payment_failed'|'payment_succeeded',invoice?:Stripe.Invoice){
   if(subscription.metadata?.type!==PLUGIN_CHECKOUT_TYPE)return null;
   const id=subscription.metadata.pluginIntent;if(!UUID.test(id)||!ID.test(subscription.id))bad(400,'invalid_receipt');
   return tx(async db=>{
    const unlocked=(await db.query('SELECT company_id,actor_id FROM public.tzfd_plugin_checkout_intents WHERE id=$1::uuid',[id])).rows[0];if(!unlocked)bad(409,'receipt_mismatch');await lock(db,unlocked.company_id,unlocked.actor_id);
    const r=await get(db,id);if(!r||r.stripe_subscription_id!==subscription.id||subscription.metadata.companyId!==r.company_id||subscription.metadata.userId!==r.actor_id)bad(409,'receipt_mismatch');if(r.state==='blocked')return {success:false,action:'plugin_payment_requires_review',userId:r.actor_id};if(r.state!=='completed')bad(409,'receipt_mismatch');
    const local=(await db.query('SELECT * FROM public.user_subscriptions WHERE id=$1 AND company_id=$2::uuid AND user_id=$3 AND stripe_subscription_id=$4 FOR UPDATE',[r.subscription_id,r.company_id,r.actor_id,subscription.id])).rows[0];if(!local)bad(409,'subscription_mismatch');
    // Initial invoice can arrive late (after downgrade or cancellation); bind original charge
    // without restoring access or revalidating it against a later renewal price.
    if(kind==='payment_succeeded'&&invoice?.billing_reason==='subscription_create'){
     const paymentId=stripeInvoicePaymentIntentId(invoice);
     if(!paymentId||stripeInvoiceSubscriptionId(invoice)!==subscription.id||invoice.currency!=='aud'||invoice.status!=='paid'||invoice.amount_paid!==r.amount_cents||(r.payment_intent_id&&r.payment_intent_id!==paymentId))bad(409,'invoice_unverified');
     await db.query('UPDATE public.tzfd_plugin_checkout_intents SET payment_intent_id=$2 WHERE id=$1::uuid',[r.id,paymentId]);
     return {success:true,action:'plugin_initial_payment_reconciled',userId:r.actor_id};
    }
    // A refunded/cancelled local subscription can never be resurrected by a late invoice.
    if(local.status==='cancelled')return {success:true,action:'plugin_subscription_terminal',userId:r.actor_id};
    const period=stripeSubscriptionPeriod(subscription);
    const cancelled=kind==='deleted'||subscription.status==='canceled';
    const failed=['past_due','unpaid','incomplete_expired','incomplete','paused'].includes(subscription.status);
    const active=subscription.status==='active'&&!cancelled&&!failed;
    if(kind==='payment_failed'&&!failed&&!cancelled)return {success:true,action:'plugin_payment_stale',userId:r.actor_id};
    if(cancelled||failed){await db.query('UPDATE public.user_subscriptions SET status=$2,updated_at=now() WHERE id=$1',[local.id,cancelled?'cancelled':'past_due']);return {success:true,action:cancelled?'plugin_subscription_cancelled':'plugin_subscription_past_due',userId:r.actor_id};}
    const planId=subscription.metadata.planId;
    const plan=(await db.query('SELECT id,features,is_active,monthly_price,yearly_price,included_credits,use_system_pool,stripe_monthly_price_id FROM public.plans WHERE id=$1',[planId])).rows[0];
    const tier=readCommercialInput(plan?.features)?.tier;
    if(!active||!period||!tier||!planMatches(plan,tier)||subscription.items.data.length!==1||subscription.items.data[0].quantity!==1||!priceMatches(subscription.items.data[0].price,plan.stripe_monthly_price_id,APPROVED_MONTHLY_AUD[tier].byok*100))bad(409,'subscription_unverified');
    // A nonpayment update cannot restore a past-due plan. Successful payment must be exact.
    if(kind==='payment_succeeded'){
     if(!invoice||stripeInvoiceSubscriptionId(invoice)!==subscription.id||invoice.currency!=='aud'||invoice.amount_paid!==APPROVED_MONTHLY_AUD[tier].byok*100||invoice.status!=='paid'||invoice.billing_reason!=='subscription_cycle')bad(409,'invoice_unverified');
     const paymentId=stripeInvoicePaymentIntentId(invoice);if(!paymentId)bad(409,'invoice_payment_unverified');
     {const exists=await db.query("SELECT id FROM public.payment_transactions WHERE gateway='stripe' AND gateway_transaction_id=$1 AND company_id=$2::uuid",[paymentId,r.company_id]);if(!exists.rows.length)await db.query(`INSERT INTO public.payment_transactions(user_id,company_id,type,gateway,gateway_transaction_id,gateway_subscription_id,amount,currency,plan_id,subscription_id,description,billing_period,credits_awarded,status,completed_at) VALUES($1,$2,'subscription','stripe',$3,$4,$5,'AUD',$6,$7,'Titan Zero plugin BYOK renewal','monthly',0,'completed',now())`,[r.actor_id,r.company_id,paymentId,subscription.id,invoice.amount_paid/100,planId,local.id]);}
    }
    await db.query(`UPDATE public.user_subscriptions SET plan_id=$2,status=CASE WHEN $3 THEN 'active' ELSE status END,current_period_start=GREATEST(current_period_start,$4),current_period_end=GREATEST(current_period_end,$5),cancel_at_period_end=$6,updated_at=now() WHERE id=$1`,[local.id,planId,kind==='payment_succeeded',period.start,period.end,subscription.cancel_at_period_end]);
    return {success:true,action:'plugin_subscription_reconciled',userId:r.actor_id};
   });
  },
  async refund(charge:Stripe.Charge){const intentId=typeof charge.payment_intent==='string'?charge.payment_intent:charge.payment_intent?.id;if(!intentId)return null;
   if(!await ensurePluginReceipt(intentId))return null;
   return tx(async db=>{const found=(await db.query(`SELECT i.*,i.transaction_id AS refund_transaction_id,i.amount_cents AS refund_amount FROM public.tzfd_plugin_checkout_intents i WHERE i.payment_intent_id=$1 UNION ALL SELECT i.*,t.id AS refund_transaction_id,(t.amount*100)::int AS refund_amount FROM public.tzfd_plugin_checkout_intents i JOIN public.payment_transactions t ON t.gateway_subscription_id=i.stripe_subscription_id AND t.company_id=i.company_id AND t.user_id=i.actor_id WHERE t.gateway='stripe' AND t.gateway_transaction_id=$1 AND i.payment_intent_id IS DISTINCT FROM $1`,[intentId])).rows;if(!found.length)return null;if(found.length!==1)bad(409,'refund_ambiguous');const match=found[0];await lock(db,match.company_id,match.actor_id);const r=await get(db,match.id);if(!r||r.state!=='completed')bad(409,'receipt_mismatch');if(charge.currency!=='aud'||charge.amount!==match.refund_amount||charge.amount_refunded<0||charge.amount_refunded>charge.amount)bad(409,'refund_unverified');
    if(charge.refunded===true&&charge.amount_refunded===charge.amount){await db.query("UPDATE public.user_subscriptions SET status='cancelled',updated_at=now() WHERE id=$1 AND stripe_subscription_id=$2",[r.subscription_id,r.stripe_subscription_id]);await db.query("UPDATE public.payment_transactions SET status='refunded',updated_at=now() WHERE id=$1",[match.refund_transaction_id]);}
    else if(charge.amount_refunded>0)await db.query("UPDATE public.payment_transactions SET status='partially_refunded',updated_at=now() WHERE id=$1 AND status NOT IN ('refunded','disputed')",[match.refund_transaction_id]);
    return {success:true,action:'plugin_refund_reconciled',userId:r.actor_id};});
  },
  async dispute(dispute:Stripe.Dispute){
   const intentId=typeof dispute.payment_intent==='string'?dispute.payment_intent:dispute.payment_intent?.id;
   if(!intentId)return null;
   if(!await ensurePluginReceipt(intentId))return null;
   return tx(async db=>{
    const found=(await db.query(`SELECT i.*,i.transaction_id AS disputed_transaction_id,i.amount_cents AS disputed_amount FROM public.tzfd_plugin_checkout_intents i WHERE i.payment_intent_id=$1 UNION ALL SELECT i.*,t.id AS disputed_transaction_id,(t.amount*100)::int AS disputed_amount FROM public.tzfd_plugin_checkout_intents i JOIN public.payment_transactions t ON t.gateway_subscription_id=i.stripe_subscription_id AND t.company_id=i.company_id AND t.user_id=i.actor_id WHERE t.gateway='stripe' AND t.gateway_transaction_id=$1 AND i.payment_intent_id IS DISTINCT FROM $1`,[intentId])).rows;
    if(!found.length)return null;if(found.length!==1)bad(409,'dispute_ambiguous');
    const match=found[0];await lock(db,match.company_id,match.actor_id);const r=await get(db,match.id);
    if(!r||!['completed','blocked'].includes(r.state)||dispute.currency!=='aud'||!Number.isInteger(dispute.amount)||dispute.amount<=0||dispute.amount>match.disputed_amount||!ID.test(dispute.id))bad(409,'dispute_unverified');
    if(r.state==='blocked')return {success:true,action:'plugin_dispute_requires_review',userId:r.actor_id};
    // Revoke only the subscription for the disputed company's receipt. The payer can
    // retain their other businesses and account. A late renewal cannot resurrect it.
    await db.query("UPDATE public.user_subscriptions SET status='cancelled',updated_at=now() WHERE id=$1 AND company_id=$2::uuid AND stripe_subscription_id=$3",[r.subscription_id,r.company_id,r.stripe_subscription_id]);
    await db.query(`UPDATE public.payment_transactions SET status=CASE WHEN status='refunded' THEN status ELSE 'disputed' END,metadata=COALESCE(metadata,'{}'::jsonb)||jsonb_build_object('plugin_dispute_id',$2::text,'plugin_dispute_amount',$3::int),updated_at=now() WHERE id=$1 AND company_id=$4::uuid`,[match.disputed_transaction_id,dispute.id,dispute.amount,r.company_id]);
    return {success:true,action:'plugin_dispute_requires_review',userId:r.actor_id,transactionId:match.disputed_transaction_id};
   });
  },
  async change(co:string,actor:string,input:PluginCheckoutInput,action:'downgrade'|'cancel'){
   if(!parsePluginCheckout(input)||!['downgrade','cancel'].includes(action))bad(400,'invalid_request');
   if(action==='downgrade'&&(!deps.salesOpen()||input.tier!=='assistant'))bad(409,'plan_unavailable');
   return tx(async db=>{await owner(db,co,actor);await lock(db,co,actor);
    const rows=(await db.query(`SELECT i.*,s.plan_id AS current_plan,s.status AS subscription_status FROM public.tzfd_plugin_checkout_intents i JOIN public.user_subscriptions s ON s.id=i.subscription_id AND s.stripe_subscription_id=i.stripe_subscription_id WHERE i.company_id=$1::uuid AND i.state='completed' AND s.status IN ('active','past_due') LIMIT 2`,[co])).rows;
    if(rows.length!==1)bad(409,'subscription_unavailable');const r=rows[0];
    if(action==='downgrade'){if(r.actor_id!==actor)bad(409,'billing_owner_review_required');await site(db,co,input);if(r.connection_id!==input.connectionId)bad(409,'site_consent_required');}
    const gateway=await deps.gateway();if(!gateway)bad(503,'gateway_unavailable');const current=await gateway.subscriptions.retrieve(r.stripe_subscription_id);
    if(current.metadata?.pluginIntent!==r.id||current.metadata?.companyId!==co||current.metadata?.userId!==r.actor_id||current.id!==r.stripe_subscription_id||!['active','past_due'].includes(current.status)||action==='downgrade'&&current.status!=='active'||current.items.data.length!==1)bad(409,'subscription_unverified');
    if(action==='cancel'){
     // Cancellation is available even if site consent was subsequently revoked.
     const updated=await gateway.subscriptions.update(current.id,{cancel_at_period_end:true},{idempotencyKey:`tzfd-cancel:${r.id}:${input.requestId}`});if(updated.id!==current.id||updated.cancel_at_period_end!==true)bad(503,'cancel_unverified');await db.query('UPDATE public.user_subscriptions SET cancel_at_period_end=true,updated_at=now() WHERE id=$1',[r.subscription_id]);return {companyId:co,actorId:actor,cancelAtPeriodEnd:true};
    }
    const p=await plans(db,'assistant');if(!p)bad(409,'plan_unavailable');
    const old=(await db.query('SELECT features FROM public.plans WHERE id=$1',[r.current_plan])).rows[0];if(readCommercialInput(old?.features)?.tier!=='agent_team'&&r.current_plan!==p.id)bad(409,'downgrade_required');
    const price=await gateway.prices.retrieve(p.stripe_monthly_price_id);if(!priceMatches(price,p.stripe_monthly_price_id,7900))bad(409,'price_unverified');
    // No proration or new charge; cheaper plan applies to future billing and limits contract now.
    const updated=await gateway.subscriptions.update(current.id,{items:[{id:current.items.data[0].id,price:p.stripe_monthly_price_id}],proration_behavior:'none',metadata:{...current.metadata,planId:p.id}},{idempotencyKey:`tzfd-downgrade:${r.id}:${input.requestId}`});
    if(updated.id!==current.id||updated.metadata.planId!==p.id||updated.items.data.length!==1||!priceMatches(updated.items.data[0].price,p.stripe_monthly_price_id,7900))bad(503,'change_unverified');await db.query('UPDATE public.user_subscriptions SET plan_id=$2,updated_at=now() WHERE id=$1',[r.subscription_id,p.id]);return {companyId:co,actorId:actor,tier:'assistant',monthlyAud:79};
   });
  },
  /** Called only after the real Stripe verifier or trusted session retrieval. */
  async complete(session:Stripe.Checkout.Session){const id=session.metadata?.pluginIntent;if(session.metadata?.type!==PLUGIN_CHECKOUT_TYPE||typeof id!=='string'||!UUID.test(id))bad(400,'invalid_receipt');const subId=typeof session.subscription==='string'?session.subscription:null;if(!subId||session.mode!=='subscription'||session.payment_status!=='paid'||session.currency!=='aud')bad(400,'invalid_receipt');const prior=(await deps.pool.query('SELECT * FROM public.tzfd_plugin_checkout_intents WHERE id=$1::uuid',[id])).rows[0];if(!prior||!matches(session.metadata,prior)||session.id!==prior.session_id||session.amount_total!==prior.amount_cents)bad(409,'receipt_mismatch');if(['completed','blocked'].includes(prior.state)){if(prior.stripe_subscription_id!==subId)bad(409,'receipt_mismatch');return {success:prior.state==='completed',action:prior.state==='completed'?'subscription_already_processed':'plugin_payment_requires_review',userId:prior.actor_id,transactionId:prior.transaction_id??undefined};}const gateway=await deps.gateway();if(!gateway)bad(503,'gateway_unavailable');const sub=await gateway.subscriptions.retrieve(subId);
   // Subscription checkout sessions normally have null payment_intent. Resolve the exact
   // Checkout invoice, not the latest subscription invoice which could be a renewal.
   const invoiceId=typeof session.invoice==='string'?session.invoice:session.invoice?.id;
   let paymentId=typeof session.payment_intent==='string'?session.payment_intent:null;
   if(invoiceId){
    const invoice=await gateway.invoices.retrieve(invoiceId,{expand:['payments']});
    const invoicePaymentId=stripeInvoicePaymentIntentId(invoice);
    if(invoice.id!==invoiceId||stripeInvoiceSubscriptionId(invoice)!==subId||invoice.billing_reason!=='subscription_create'||invoice.status!=='paid'||invoice.currency!=='aud'||invoice.amount_paid!==prior.amount_cents||!invoicePaymentId||(paymentId&&paymentId!==invoicePaymentId))bad(409,'invoice_unverified');
    paymentId=invoicePaymentId;
   }
   if(!paymentId)bad(409,'invoice_unverified');
   const payment=await gateway.paymentIntents.retrieve(paymentId,{expand:['latest_charge']});
   const charge=payment.latest_charge;
   if(payment.id!==paymentId||payment.status!=='succeeded'||payment.currency!=='aud'||payment.amount_received!==prior.amount_cents||!charge||typeof charge==='string'||charge.amount!==prior.amount_cents||charge.currency!=='aud')bad(409,'payment_unverified');
   const reversed=typeof charge==='string'||!charge||charge.refunded||charge.disputed;
   const period=stripeSubscriptionPeriod(sub);if(!period||sub.status!=='active'||sub.items.data.length!==1||sub.items.data[0].quantity!==1)bad(409,'subscription_unverified');
   return tx(async db=>{const unlocked=(await db.query('SELECT company_id,actor_id FROM public.tzfd_plugin_checkout_intents WHERE id=$1::uuid',[id])).rows[0];if(!unlocked)bad(409,'receipt_mismatch');await lock(db,unlocked.company_id,unlocked.actor_id);const r=await get(db,id);if(!r||!matches(session.metadata,r)||!matches(sub.metadata,r)||session.id!==r.session_id||session.amount_total!==r.amount_cents||sub.items.data[0].price.id!==r.price_id||!priceMatches(sub.items.data[0].price,r.price_id,r.amount_cents))bad(409,'receipt_mismatch');if(r.state==='completed'){if(r.stripe_subscription_id!==subId)bad(409,'receipt_mismatch');return {success:true,action:'subscription_already_processed',userId:r.actor_id,transactionId:r.transaction_id};}if(r.state!=='ready')bad(409,'receipt_mismatch');try{if(reversed)bad(409,'payment_reversed');await owner(db,r.company_id,r.actor_id);await site(db,r.company_id,{connectionId:r.connection_id,pairingRevision:r.pairing_revision,tier:r.tier});const p=await plans(db,r.tier);if(!p||p.id!==r.plan_id||p.stripe_monthly_price_id!==r.price_id)bad(409,'plan_changed');await noCurrent(db,r.company_id,r.actor_id);}catch(e){if(!(e instanceof PluginCheckoutError))throw e;await db.query("UPDATE public.tzfd_plugin_checkout_intents SET state='blocked',stripe_subscription_id=$2,payment_intent_id=$3,updated_at=now() WHERE id=$1::uuid",[id,subId,paymentId]);return {success:false,action:'plugin_payment_requires_review',userId:r.actor_id};}
    const subscription=(await db.query(`INSERT INTO public.user_subscriptions(user_id,company_id,plan_id,status,current_period_start,current_period_end,stripe_subscription_id,cancel_at_period_end,billing_period) VALUES($1,$2,$3,'active',$4,$5,$6,false,'monthly') RETURNING id`,[r.actor_id,r.company_id,r.plan_id,period.start,period.end,subId])).rows[0].id;
    const transaction=(await db.query(`INSERT INTO public.payment_transactions(user_id,company_id,type,gateway,gateway_transaction_id,gateway_subscription_id,amount,currency,plan_id,subscription_id,description,billing_period,credits_awarded,status,completed_at) VALUES($1,$2,'subscription','stripe',$3,$4,$5,'AUD',$6,$7,'Titan Zero plugin BYOK subscription','monthly',0,'completed',now()) RETURNING id`,[r.actor_id,r.company_id,session.id,subId,r.amount_cents/100,r.plan_id,subscription])).rows[0].id;
    await db.query("UPDATE public.tzfd_plugin_checkout_intents SET state='completed',subscription_id=$2,stripe_subscription_id=$3,transaction_id=$4,payment_intent_id=$5,updated_at=now() WHERE id=$1::uuid",[id,subscription,subId,transaction,paymentId]);return {success:true,action:'plugin_subscription_created',userId:r.actor_id,transactionId:transaction};});
  },
 };
 return service;
}

/** Signed invoice handler path; generic initial invoices remain unaffected. */
export async function dispatchPluginPaidInvoice(invoice:Stripe.Invoice,gateway:PluginCheckoutGateway,service:Pick<ReturnType<typeof createPluginCheckoutService>,'lifecycle'>,resolvedSubscription?:Stripe.Subscription){
 if(!['subscription_create','subscription_cycle'].includes(invoice.billing_reason??''))return null;
 const subscriptionId=stripeInvoiceSubscriptionId(invoice);if(!subscriptionId)return null;
 const sub=resolvedSubscription??await gateway.subscriptions.retrieve(subscriptionId);
 if(sub.metadata?.type!==PLUGIN_CHECKOUT_TYPE)return null;
 if(sub.id!==subscriptionId)bad(409,'invoice_unverified');
 const receipt=stripeInvoicePaymentIntentId(invoice)?invoice:await gateway.invoices.retrieve(invoice.id,{expand:['payments']});
 if(receipt.id!==invoice.id||receipt.billing_reason!==invoice.billing_reason||stripeInvoiceSubscriptionId(receipt)!==subscriptionId||receipt.status!=='paid'||invoice.status!=='paid'||receipt.currency!==invoice.currency||receipt.amount_paid!==invoice.amount_paid||!stripeInvoicePaymentIntentId(receipt))bad(409,'invoice_unverified');
 return service.lifecycle(sub,'payment_succeeded',receipt);
}
