import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

test('shared app module graph cannot eagerly inject Stripe on private invoice paths',()=>{
 const root=fileURLToPath(new URL('../../client/src/',import.meta.url));
 function scan(dir){
  for(const entry of readdirSync(dir,{withFileTypes:true})){
   const path=join(dir,entry.name);
   if(entry.isDirectory())scan(path);
   else if(/\.[cm]?[jt]sx?$/.test(entry.name)){
    const source=readFileSync(path,'utf8');
    assert.doesNotMatch(source,/(?:from\s*|import\s*\(\s*|import\s*|require\s*\(\s*)["']@stripe\/stripe-js["']/,path+' must use the non-eager /pure entry');
   }
  }
 }
 scan(root);
 const payment=readFileSync(join(root,'components/CreditPurchaseDialog.tsx'),'utf8');
 assert.match(payment,/import \{ loadStripe \} from "@stripe\/stripe-js\/pure"/);
 assert.match(payment,/type Stripe = NonNullable<Awaited<ReturnType<typeof loadStripe>>>/);
 assert.match(payment,/if \(stripeConfig\?\.publicKey && !stripePromise\) \{[\s\S]*?setStripePromise\(loadStripe\(stripeConfig\.publicKey\)\)/);
});
