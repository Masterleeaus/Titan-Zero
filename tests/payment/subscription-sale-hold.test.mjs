import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';
import {stripeCheckoutSaleHold,subscriptionSalesPaused,subscriptionPlanChangePaused,publicSubscriptionCatalogue,STRIPE_CHECKOUT_PATH,SUBSCRIPTION_NEW_SALE_PATHS,STRIPE_PLAN_CHANGE_PATH} from '../../server/engines/payment/subscription-sale-hold.ts';

const handlers = new Map();
const auth = (_req,_res,next)=>next();
function registerSyntheticHold(app) {
 app.post(STRIPE_CHECKOUT_PATH,auth,stripeCheckoutSaleHold);
 app.post([...SUBSCRIPTION_NEW_SALE_PATHS],auth,subscriptionSalesPaused);
 app.post(STRIPE_PLAN_CHANGE_PATH,auth,subscriptionPlanChangePaused);
}
registerSyntheticHold({post(paths,middleware,callback){assert.equal(middleware,auth);for(const path of Array.isArray(paths)?paths:[paths]){assert.ok(!handlers.has(path));handlers.set(path,callback);}}});
function run(path,body){let next=0;const res={statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(s){this.statusCode=s;return this;},json(x){this.body=x;return this;}};handlers.get(path)({body},res,()=>{next++;});return {res,next};}
test('exact mounted new SaaS sale routes hold before any downstream provider',()=>{
 assert.deepEqual([...handlers.keys()], ['/api/stripe/create-checkout-session','/api/stripe/plugin-checkout','/api/razorpay/create-subscription','/api/paypal/create-subscription','/api/paystack/initialize-subscription','/api/mercadopago/create-subscription','/api/stripe/change-plan']);
 for(const path of SUBSCRIPTION_NEW_SALE_PATHS){for(const body of [{planId:'legacy'},{type:'credits'},null]){const {res,next}=run(path,body);assert.equal(res.statusCode,503);assert.equal(res.body.error,'subscription_sales_paused');assert.equal(res.headers['Cache-Control'],'no-store');assert.equal(next,0);}}
 for(const body of [{type:'subscription'}, {type:'Subscription'}, {type:['credits']}, null, {}]){const {res,next}=run(STRIPE_CHECKOUT_PATH,body);assert.equal(res.statusCode,503);assert.equal(next,0);}
 assert.equal(run(STRIPE_CHECKOUT_PATH,{type:'credits'}).next,1);
 assert.equal(run(STRIPE_PLAN_CHANGE_PATH,{newPlanId:'unapproved'}).res.body.error,'subscription_plan_change_paused');
});
test('unrelated receipt, webhook, cancel, reactivate, refund, credits and payment routes are untouched',()=>{
 for(const p of ['/api/stripe/webhook','/api/stripe/verify-session','/api/stripe/cancel-subscription','/api/stripe/reactivate-subscription','/api/stripe/plugin-cancel','/api/stripe/plugin-expire','/api/stripe/plugin-downgrade','/api/stripe/create-payment-intent','/api/razorpay/verify-subscription','/api/razorpay/create-order','/api/paypal/create-order','/api/paypal/cancel-subscription','/api/paystack/initialize-credits','/api/paystack/refund','/api/mercadopago/create-preference','/api/mercadopago/confirm-subscription','/api/business/invoices/pay'])assert.ok(!handlers.has(p),p);
});
test('sale discovery shows only exact active local Free; no legacy or unknown paid offer or invented price',()=>{
 const free={id:'local-free',name:'Free',isActive:true,monthlyPrice:'0.00',yearlyPrice:null};
 const plans=[free,{...free,id:'legacy-assistant',name:'Assistant',monthlyPrice:'99.00'}, {...free,id:'legacy-managed',features:{titan_zero_commercial:{tier:'assistant'}}}, {...free,name:'Free',monthlyPrice:'79.00'}, {...free,yearlyPrice:'1.00'}, {...free,name:'Solo',monthlyPrice:'0.00'}, {...free,isActive:false}, {...free,monthlyPrice:null}, {...free,monthlyPrice:'0e0'}, null];
 assert.deepEqual(publicSubscriptionCatalogue(plans),[free]);assert.equal(plans.length,10);assert.equal(publicSubscriptionCatalogue([free])[0],free);
});
test('actual canonical registration order is before every gateway and both catalogue reads filter discovery only',()=>{
 const payment=fs.readFileSync(new URL('../../server/routes/core/payment-routes.ts',import.meta.url),'utf8');
 assert.match(payment,/import \{ authenticateToken \} from "\.\.\/\.\.\/middleware\/auth"/);
 for(const call of ['app.post(STRIPE_CHECKOUT_PATH, authenticateToken, stripeCheckoutSaleHold)','app.post([...SUBSCRIPTION_NEW_SALE_PATHS], authenticateToken, subscriptionSalesPaused)','app.post(STRIPE_PLAN_CHANGE_PATH, authenticateToken, subscriptionPlanChangePaused)']){
  assert.ok(payment.indexOf(call)>=0);assert.ok(payment.indexOf(call)<payment.indexOf('app.use("/api/stripe"'));
 }
 for(const gate of ['stripe','razorpay','paypal','paystack','mercadopago'])assert.ok(payment.includes(`app.use("/api/${gate}"`));
 const subscription=fs.readFileSync(new URL('../../server/routes/subscription-routes.ts',import.meta.url),'utf8');
 assert.equal((subscription.match(/res\.json\(publicSubscriptionCatalogue\(plans\)\)/g)||[]).length,2);
 assert.match(subscription,/getUserSubscription\(req\.userId!\);\s*res\.json\(subscription\s*\|\|\s*null\);/);
});

test('actual Express route matcher blocks variants before mounted synthetic gateway handlers',()=>{
 const app=express();registerSyntheticHold(app);
 // No server/socket/provider client. Inspect the same Express Router path matcher used by the application.
 const layers=app._router.stack.filter(layer=>layer.route?.methods.post);
 for(const path of [STRIPE_CHECKOUT_PATH,...SUBSCRIPTION_NEW_SALE_PATHS,STRIPE_PLAN_CHANGE_PATH]){
  for(const variant of [path,path+'/',path.toUpperCase(),path.toUpperCase()+'/'])assert.ok(layers.some(layer=>layer.match(variant)),variant);
 }
 for(const p of ['/api/stripe/webhook','/api/stripe/plugin-cancel','/api/stripe/plugin-downgrade','/api/paypal/create-order','/api/paystack/initialize-credits','/api/stripe/create-payment-intent'])assert.ok(!layers.some(layer=>layer.match(p)),p);
});
