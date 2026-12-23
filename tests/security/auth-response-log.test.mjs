import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { omitAuthResponseBody } from '../../server/utils/auth-response-log.ts';

test('all login, session and two-step responses—including team auth—omit bodies', () => {
  for (const path of ['/api/auth', '/api/auth/login', '/api/auth/refresh', '/api/auth/me',
    '/api/auth/two-step/enrol/start', '/api/auth/two-step/enrol/finish', '/api/auth/two-step/backup-codes',
    '/API/Auth/TWO-STEP/SETUP', '/api/admin/auth/cleanup-tokens', '/api/admin/team/auth/me', '/api/team/auth/login']) {
    assert.equal(omitAuthResponseBody(path), true, path);
  }
  assert.equal(omitAuthResponseBody('/api/appointments'), false);
  assert.equal(omitAuthResponseBody('/api/authors'), false);
});

test('mounted request logger gates response capture before JSON stringify', () => {
  const code = readFileSync(new URL('../../server/index.ts', import.meta.url), 'utf8');
  assert.match(code, /if \(!sensitiveInvoice && !omitAuthResponseBody\(path\)\) capturedJsonResponse = bodyJson/);
});

test('omit exact mounted Stripe checkout, client secret and admission recovery bodies only',()=>{
  for(const path of ['/api/stripe/create-checkout-session','/api/stripe/create-payment-intent','/api/stripe/plugin-checkout',
    '/api/stripe/subscription-checkout-status','/api/stripe/subscription-checkout-release','/API/Stripe/PLUGIN-CHECKOUT/'])
    assert.equal(omitAuthResponseBody(path),true,path);
  for(const path of ['/api/stripe/config','/api/stripe/verify-session','/api/stripe/create-checkout-session-extra','/api/stripe/plugin-checkout/history','/api/stripex/plugin-checkout','/api/other/create-checkout-session'])
    assert.equal(omitAuthResponseBody(path),false,path);
});

test('actual mounted request logger never captures or serializes a Stripe checkout URL or client secret',async()=>{
  const {default:express}=await import('express');
  const {transformSync}=await import('esbuild');
  const {redactWebhookTokenPath,isSensitiveInvoicePath}=await import('../../server/utils/redact-webhook-path.ts');
  const code=readFileSync(new URL('../../server/index.ts',import.meta.url),'utf8').replaceAll('\r\n','\n');
  const start=code.indexOf('app.use((req, res, next) => {\n  const start = Date.now();');
  assert.ok(start>=0);
  const end=code.indexOf('(async () => {',start);assert.ok(end>start);
  const app=express(),logs=[],counts=new Map();
  const middleware=transformSync(code.slice(start,end),{loader:'ts',format:'cjs'}).code;
  runInNewContext(middleware,{app,redactWebhookTokenPath,isSensitiveInvoicePath,omitAuthResponseBody,log:x=>logs.push(x)},{filename:'mounted-request-logger.test.js',timeout:1000});
  const protectedPaths=['/api/stripe/create-checkout-session','/api/stripe/create-payment-intent','/api/stripe/plugin-checkout','/api/stripe/subscription-checkout-status','/api/stripe/subscription-checkout-release'];
  const ordinary='/api/stripe/config';
  for(const path of [...protectedPaths,ordinary]){
    app.all(path,(_req,res)=>res.json({toJSON(){counts.set(path,(counts.get(path)||0)+1);return {url:'https://checkout.stripe.com/synthetic-private-marker',clientSecret:'synthetic-private-secret'};}}));
  }
  const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});
  try{
    for(const path of [...protectedPaths,ordinary]){
      const response=await fetch('http://127.0.0.1:'+server.address().port+path);
      assert.equal(response.status,200);assert.equal((await response.json()).clientSecret,'synthetic-private-secret');
      assert.equal(counts.get(path),path===ordinary?2:1,'logger must not invoke a second JSON serialization: '+path);
    }
    assert.equal(logs.length,protectedPaths.length+1);
    for(const path of protectedPaths){
      const line=logs.find(x=>x.includes(path+' '));assert.ok(line);assert.doesNotMatch(line,/ :: /);
    }
    assert.match(logs.find(x=>x.includes(ordinary+' ')),/ :: /);
  }finally{await new Promise(r=>{server.close(r);server.closeAllConnections();});}
});
