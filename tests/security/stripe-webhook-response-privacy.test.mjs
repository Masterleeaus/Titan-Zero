import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { runInNewContext } from "node:vm";
import express from "express";
import { transformSync } from "esbuild";
import Stripe from "stripe";
import { verifyStripeWebhookEvent, StripeWebhookSecretMissingError } from "../../server/engines/payment/gateways/stripe/webhook-verify.ts";

const secret = "whsec_synthetic_webhook_not_real";
const payloadMarker = "synthetic-private-webhook-payload-marker";
const headerMarker = "synthetic-private-webhook-header-marker";
const stripe = new Stripe("sk_test_synthetic_offline_not_real");
const payload = JSON.stringify({id:"evt_synthetic",object:"event",type:"synthetic.unhandled",data:{object:{privateMarker:payloadMarker}}});
const signature = (body, time = Math.floor(Date.now()/1000)) => `t=${time},v1=${createHmac("sha256",secret).update(`${time}.${body}`).digest("hex")}`;

// Mount the exact reviewed gateway's existing handler, with offline SDK and
// synthetic side-effect probes. No credentials, provider calls or DB access.
function mountedHandler() {
  const source=readFileSync(new URL("../../server/engines/payment/gateways/stripe/routes.ts",import.meta.url),"utf8").replaceAll("\r\n","\n");
  const mount=readFileSync(new URL("../../server/routes/core/payment-routes.ts",import.meta.url),"utf8");
  assert.match(mount,/app\.use\("\/api\/stripe", stripeRouter\)/);
  const start=source.indexOf("router.post('/webhook', async (req, res) => {");
  const end=source.indexOf("export const stripeRouter = router;",start);
  assert.ok(start>=0&&end>start);
  const router=express.Router(),errors=[],receipts=[],audits=[],failed=[];
  let configured=secret;
  runInNewContext(transformSync(source.slice(start,end),{loader:"ts",format:"cjs"}).code,{
    router,Buffer,getStripeClient:async()=>stripe,getStripeWebhookSecret:async()=>configured,
    verifyStripeWebhookEvent,StripeWebhookSecretMissingError,
    logger:{error:(...args)=>errors.push(args),info:()=>{}},
    recordWebhookReceived:async(...args)=>receipts.push(args),
    PaymentAuditService:{logWebhookReceived:async(...args)=>audits.push(args)},
    queueFailedWebhook:async(...args)=>failed.push(args),
  },{filename:"stripe-mounted-webhook.test.js",timeout:1000});
  const app=express();
  app.use(express.json({verify(req,_res,buf){req.rawBody=buf;}}));
  app.use("/api/stripe",router);
  return {app,errors,receipts,audits,failed,setSecret(value){configured=value;}};
}

test("actual mounted Stripe webhook verification never logs or returns raw SDK error, header or payload",async()=>{
  const fixture=mountedHandler();
  const server=await new Promise(resolve=>{const s=fixture.app.listen(0,"127.0.0.1",()=>resolve(s));});
  const post=async(body,header)=>{
    const headers={"Content-Type":"application/json"};if(header!==undefined)headers["Stripe-Signature"]=header;
    const response=await fetch(`http://127.0.0.1:${server.address().port}/api/stripe/webhook`,{method:"POST",headers,body});
    return {status:response.status,body:await response.text()};
  };
  try {
    const badHeader=`t=${Math.floor(Date.now()/1000)},v1=${headerMarker}`;
    // The real SDK rejects and holds attacker-controlled values: prove the
    // test exercises that exact error, rather than a hand-made harmless Error.
    assert.throws(()=>verifyStripeWebhookEvent(stripe,payload,badHeader,secret),error=>error.type==="StripeSignatureVerificationError"&&error.header===badHeader&&error.payload===payload);
    for(const [body,header] of [[payload,badHeader],[payload.replace("synthetic.unhandled","synthetic.changed"),signature(payload)],[payload,signature(payload,Math.floor(Date.now()/1000)-3600)]]){
      const result=await post(body,header);
      assert.deepEqual(fixture.errors.at(-1),["Webhook signature verification failed",undefined,"Stripe"]);
      assert.deepEqual(result,{status:400,body:"Webhook signature verification failed"});
      assert.doesNotMatch(JSON.stringify([result,fixture.errors]),new RegExp(`${payloadMarker}|${headerMarker}|${secret}`));
      assert.deepEqual(fixture.receipts,[]);assert.deepEqual(fixture.audits,[]);assert.deepEqual(fixture.failed,[]);
    }
    assert.deepEqual(await post(payload,undefined),{status:400,body:"No signature provided"});
    fixture.setSecret("");
    assert.deepEqual(await post(payload,signature(payload)),{status:503,body:"Stripe webhook secret is not configured"});
    assert.deepEqual(fixture.errors.at(-1),["Stripe webhook rejected: no webhook secret configured",undefined,"Stripe"]);
    assert.deepEqual(fixture.receipts,[]);assert.deepEqual(fixture.audits,[]);assert.deepEqual(fixture.failed,[]);
    fixture.setSecret(secret);
    const accepted=await post(payload,signature(payload));
    assert.equal(accepted.status,200);assert.deepEqual(JSON.parse(accepted.body),{received:true});
    assert.deepEqual(fixture.receipts,[["stripe"]]);assert.equal(fixture.audits.length,1);assert.deepEqual(fixture.failed,[]);
  }finally{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});}
});
