import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
test('active generic and Front Desk discovery cannot mount legacy purchase logic or fetch stale offers',()=>{
 const upgrade=read('client/src/pages/Upgrade.tsx');
 const active=upgrade.slice(upgrade.indexOf('export function UpgradePlansContent()'),upgrade.indexOf('export function LegacySubscriptionOffersCandidate()'));
 assert.match(active,/New subscriptions and plan changes are paused/);
 assert.match(active,/existing subscriptions and their cancellation remain in Billing/i);
 assert.match(active,/frontDesk\.trial/);assert.match(active,/href=\{FRONT_DESK_CONNECT_PATH\}/);
 assert.doesNotMatch(active,/useQuery|useMutation|apiRequest|checkout\.razorpay|<LegacySubscriptionOffersCandidate|sortedPlans|showPaymentDialog|selectedPlan/);
 assert.match(upgrade,/export default function Upgrade\(\) \{\s*return <UpgradePlansContent \/>/);
});
test('existing contract, cancellation, credit dialog and receipt recovery remain separate Billing paths',()=>{
 const billing=read('client/src/pages/Billing.tsx'),credit=read('client/src/components/CreditPurchaseDialog.tsx');
 assert.match(billing,/queryKey: \["\/api\/user-subscription"\]/);assert.match(billing,/button-cancel-subscription/);assert.match(billing,/endpoint = "\/api\/stripe\/cancel-subscription"/);
 assert.match(billing,/<UpgradePlansContent \/>/);assert.match(billing,/selectedPackageId && \(\s*<CreditPurchaseDialog/);assert.match(billing,/\/api\/paystack\/verify-subscription/);
 assert.match(credit,/\/api\/razorpay\/create-order/);assert.match(credit,/import \{ loadStripe \} from "@stripe\/stripe-js\/pure"/);
 assert.doesNotMatch(billing,/<LegacySubscriptionOffersCandidate|queryKey: \["\/api\/plans"\]/);
});
