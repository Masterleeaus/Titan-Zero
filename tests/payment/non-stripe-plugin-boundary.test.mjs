import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as boundary from '../../server/engines/payment/legacy-plugin-boundary.ts';

const plugin = { features: { titan_zero_commercial: { origin: 'plugin', catalogue_version: 'old' } },
  razorpayPlanId: 'old', paypalMonthlyPlanId: 'old', paystackMonthlyPlanCode: 'old', mercadopagoMonthlyPlanId: 'old' };
const native = { features: { titan_zero_commercial: { origin: 'native' } } };
const path = (gateway, file) => new URL('../../server/engines/payment/gateways/' + gateway + '/' + file + '.ts', import.meta.url);
const source = (gateway, file) => fs.readFileSync(path(gateway, file), 'utf8');
const blocked = boundary.LEGACY_PLUGIN_BILLING_ERROR;
const providerCalls = [];
function evaluate(code, mocks) {
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(code, {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS}}).outputText,
    {module, exports: module.exports, require(name) {
      if (name.endsWith('legacy-plugin-boundary')) return boundary;
      if (name.endsWith('/storage')) return {storage: mocks.storage};
      if (name.endsWith('/logger')) return {logger: {error(e) {throw new Error(String(e));}, info() {}, warn() {}}};
      return new Proxy({}, { get: (_, key) => mocks[key] ?? (() => {providerCalls.push(String(key)); throw new Error('unexpected side effect ' + String(key));}) });
    }, ...mocks});
  return module.exports;
}
function route(gateway, endpoint, mocks) {
  const code = source(gateway, 'routes');
  const ast = ts.createSourceFile('routes.ts', code, ts.ScriptTarget.Latest, true);
  const entry = ast.statements.find(s => ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) &&
    s.expression.expression.getText(ast) === 'router.post' && s.expression.arguments[0]?.text === endpoint);
  assert.ok(entry, endpoint);
  return evaluate('module.exports = ' + entry.expression.arguments.at(-1).getText(ast), {...boundary, ...mocks});
}
function fixture(plan, current) {
  return {
    storage: {
      getUser: async () => ({email: 'owner@example.test'}),
      getPlan: async id => id === 'plugin' ? plugin : native,
      getUserSubscription: async () => current,
      getAllUserSubscriptions: async () => current ? [current] : [],
      getUserSubscriptionByPaystackCode: async () => current,
      getPaymentTransactionByGatewayId: async () => null,
    },
    logger: {error(message, error) {throw error ?? new Error(message);}, info() {}, warn() {}},
    isRazorpayEnabled: async () => true, isRazorpayConfigured: async () => true,
    isPaystackEnabled: async () => true, isPaystackConfigured: async () => true,
    isPayPalEnabled: async () => true, getPayPalClient: async () => ({}),
    isMercadoPagoEnabled: async () => true, getMercadoPagoClient: async () => ({}),
    fetchRazorpaySubscription: async () => ({notes: {userId:'u', planId:plan}}),
    fetchPayPalSubscription: async () => ({status:'ACTIVE'}),
    fetchMercadoPagoSubscription: async () => ({status:'authorized'}),
    verifyPaymentSignature: async () => true,
    verifyPaystackTransaction: async () => ({status:'success',metadata:{userId:'u',planId:plan}}),
  };
}
async function invoke(gateway, method, plan, current) {
  const mocks = fixture(plan, current);
  const res = {code: 200, status(code) {this.code=code; return this;}, json(value) {this.value=value; return this;}};
  await route(gateway, method, mocks)({userId:'u',body:{planId:plan,subscriptionId:'provider',reference:'p',razorpay_subscription_id:'s',razorpay_payment_id:'p',razorpay_signature:'sig'}},res);
  return res;
}

test('explicit plugin origin (even malformed metadata and stale provider identifiers) fails closed, native and legacy remain allowed', async () => {
  assert.equal(boundary.isPluginOriginPlan(plugin), true);
  assert.equal(boundary.isPluginOriginPlan(native), false);
  assert.equal(boundary.isPluginOriginPlan({}), false);
  assert.equal(boundary.isPluginOriginPlan(null), false);
  const lookup = fixture('native').storage;
  assert.equal(await boundary.isPluginOriginReference(lookup, {planId:'plugin'}), true);
  assert.equal(await boundary.isPluginOriginReference(lookup, {planId:'native'}), false);
  assert.equal(await boundary.isPluginOriginReference(lookup, undefined), false);
});
for (const [gateway, create, confirm] of [
  ['razorpay','/create-subscription','/verify-subscription'],
  ['paypal','/create-subscription','/confirm-subscription'],
  ['paystack','/initialize-subscription','/verify-subscription'],
  ['mercadopago','/create-subscription','/confirm-subscription'],
]) {
  test(gateway+' actual create/confirm/cancel callbacks deny plugin plan or existing plugin before mutation', async () => {
    for (const endpoint of [create,confirm]) {
      for (const [plan,current] of [['plugin',null],['native',{planId:'plugin'}]]) {
        const res=await invoke(gateway,endpoint,plan,current);
        assert.equal(res.code,409);
        assert.equal(res.value.error,blocked);
      }
    }
    const res=await invoke(gateway,'/cancel-subscription','native',{planId:'plugin'});
    assert.equal(res.code,409);
    assert.equal(res.value.error,blocked);
    // Native plan with no provider ID must continue to its existing provider-config error.
    const control=await invoke(gateway,create,'native',null);
    assert.equal(control.code,400);
    assert.notEqual(control.value.error,blocked);
  });
}
test('actual webhook handlers deny plugin origin before storage or provider writes', async () => {
  const current = {id:'local',planId:'plugin',userId:'u',paypalSubscriptionId:'p',mercadopagoSubscriptionId:'p'};
  const event = {id:'p',notes:{userId:'u',planId:'native'},metadata:{userId:'u',planId:'native'},reference:'r',subscription:{subscription_code:'p'}};
  for (const [gateway, cases] of Object.entries({
    razorpay: ['handleSubscriptionActivated','handleSubscriptionCharged','handleSubscriptionPending','handleSubscriptionHalted','handleSubscriptionCancelled','handleSubscriptionCompleted'].map(name=>[name,[event,event]]),
    paypal: ['handleSubscriptionActivated','handleSubscriptionRenewed','handleSubscriptionCancelled','handlePaymentFailed'].map(name=>[name,['p',event]]),
    paystack: ['handleChargeSuccess','handleSubscriptionDisable','handleSubscriptionNotRenew','handleInvoicePaymentFailed'].map(name=>[name,[{...event,subscription_code:'p'}]]),
    mercadopago: ['handleSubscriptionAuthorized','handleSubscriptionCancelled','handlePaymentFailed'].map(name=>[name,['p',event]]),
  })) {
    const handlers=evaluate(source(gateway,'handlers'),fixture('native',current));
    for (const [name,args] of cases) {
      const result=await handlers[name](...args);
      assert.equal(result.error,blocked,gateway+' '+name);
      assert.equal(result.success,false);
    }
  }
  assert.deepEqual(providerCalls,[]);
});
test('actual refund/dispute webhook handlers reject legacy plugin receipts', async () => {
  for (const [gateway, cases] of Object.entries({
    razorpay: [['handleRefundCreated',[{payment_id:'p'},{}]],['handleDispute',[{payment_id:'p'},{}]]],
    paypal: [['handleCaptureRefunded',['p',{},'event']],['handleDisputeCreated',['d',{disputed_transactions:[{seller_transaction_id:'p'}]}]]],
    paystack: [['handleRefundProcessed',[{transaction_reference:'p'}]],['handleChargeback',[{transaction:{reference:'p'}}]]],
    mercadopago: [['handleRefundProcessed',['p',{}]],['handleDisputeCreated',['d','p','test']]],
  })) {
    const mocks=fixture('native',null);
    mocks.storage.getPaymentTransactionByGatewayId=async()=>({planId:'plugin'});
    const handlers=evaluate(source(gateway,'handlers'),mocks);
    for (const [name,args] of cases) {
      const result=await handlers[name](...args);
      assert.equal(result.error,blocked,gateway+' '+name);
      assert.equal(result.success,false);
    }
  }
  assert.deepEqual(providerCalls,[]);
});
