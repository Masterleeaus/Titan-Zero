import test from 'node:test';
import assert from 'node:assert/strict';
import { loginForLocation, frontDeskIntentDestination, continueFrontDeskIntent } from '../../client/src/lib/plugin-billing-intent.ts';
import { afterSignInPath, startTwoStep } from '../../client/src/lib/two-step.ts';
const billing='/app/billing?origin=plugin';
const intent='?intent=plugin_billing';
test('only canonical plugin billing path carries fixed login intent; no site IDs or checkout receipt bits',()=>{
 assert.equal(loginForLocation('/app/billing','?origin=plugin&site=other&company=other&plugin_checkout=return'),'/login'+intent);
 for(const [p,s] of [['/app/billing','?origin=native'],['/app/billing','?origin=plugin&origin=native'],['/app/billing/other','?origin=plugin'],['/app','?origin=plugin'],['https://evil.invalid/app/billing','?origin=plugin']])assert.equal(loginForLocation(p,s),'/login');
});
test('fixed intent never chooses arbitrary redirects or forwards unrelated auth query',()=>{
 assert.equal(frontDeskIntentDestination(intent+'&returnTo=https://evil.invalid&site=other'),billing);
 for(const x of ['?intent=https://evil.invalid','?intent=plugin_billing&intent=other','?returnTo='+encodeURIComponent(billing),'?origin=plugin',''])assert.equal(frontDeskIntentDestination(x),undefined);
 assert.equal(continueFrontDeskIntent('/two-step',intent+'&site=other'),'/two-step'+intent);
 assert.equal(continueFrontDeskIntent('/login','?intent=other'),'/login');
});
test('MFA challenge preserves fixed intent, no tokens in address, invitation remains first priority',()=>{
 const items=new Map(); globalThis.sessionStorage={getItem:k=>items.get(k)??null,setItem:(k,v)=>items.set(k,v),removeItem:k=>items.delete(k)};
 globalThis.window={location:{href:'/login'+intent,search:intent}};
 startTwoStep({twoStepRequired:true,mode:'verify',challengeToken:'a'.repeat(64),expiresIn:300});
 assert.equal(window.location.href,'/two-step'+intent); assert.equal(afterSignInPath('admin'),billing);
 items.set('pendingInviteToken','b'.repeat(64));assert.equal(afterSignInPath('admin'),'/invite/'+'b'.repeat(64));
 items.delete('pendingInviteToken');window.location.search='?intent=https://evil.invalid';assert.equal(afterSignInPath('admin'),'/admin');assert.equal(afterSignInPath('user'),'/app');
 delete globalThis.sessionStorage;delete globalThis.window;
});

test('old Front Desk upgrade/connect aliases use fixed canonical destinations and discard all IDs',()=>{
 assert.equal(loginForLocation('/app/front-desk/upgrade','?plan=assistant&site=foreign&returnTo=https://evil.invalid'),'/login?intent=plugin_upgrade_assistant');
 assert.equal(loginForLocation('/app/front-desk/connect','?company=foreign'),'/login?intent=plugin_connect');
 assert.equal(loginForLocation('/app/settings','?tab=front-desk&site=foreign'),'/login?intent=plugin_connect');
 assert.equal(loginForLocation('/app/settings','?tab=front-desk&tab=account'),'/login');
 assert.equal(loginForLocation('/app/front-desk/connect/other',''),'/login');
 assert.equal(frontDeskIntentDestination('?intent=plugin_connect&returnTo=https://evil.invalid'),'/app/settings?tab=front-desk');
 assert.equal(frontDeskIntentDestination('?intent=plugin_billing&intent=plugin_connect'),undefined);
 assert.equal(continueFrontDeskIntent('/two-step','?intent=plugin_connect&company=foreign'),'/two-step?intent=plugin_connect');
});

test('native shared plan and trial choices are bounded through login and MFA; dedicated management stays separate',()=>{
 const native='/app/billing?tab=plans&for=front-desk';
 assert.equal(loginForLocation('/app/front-desk/trial','?plan=agent_team&site=foreign'),'/login?intent=plugin_trial_agent_team');
 assert.equal(frontDeskIntentDestination('?intent=plugin_trial_agent_team&checkout_id=other'),native+'&plan=agent_team&trial=1');
 assert.equal(frontDeskIntentDestination('?intent=plugin_upgrade_assistant'),native+'&plan=assistant');
 assert.equal(frontDeskIntentDestination('?intent=plugin_upgrade'),native);
 assert.equal(loginForLocation('/app/billing','?tab=plans&for=front-desk&plan=assistant&trial=1'),'/login?intent=plugin_trial_assistant');
 assert.equal(loginForLocation('/app/front-desk/upgrade','?plan=assistant&plan=agent_team'),'/login?intent=plugin_upgrade');
 assert.equal(frontDeskIntentDestination('?intent=plugin_upgrade_admin'),undefined);
 assert.equal(continueFrontDeskIntent('/two-step','?intent=plugin_trial_agent_team&site=foreign'),'/two-step?intent=plugin_trial_agent_team');
 assert.equal(frontDeskIntentDestination('?intent=plugin_billing'),billing);
});
