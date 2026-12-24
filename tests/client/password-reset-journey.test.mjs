import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../client/src/pages/LoginPage.tsx', import.meta.url), 'utf8');
const start = source.indexOf('  const handleResetPassword =');
const end = source.indexOf('  const getCardTitle =', start);
assert.ok(start >= 0 && end > start);
const handler = stripTypeScriptTypes(source.slice(start, end)) + '\nhandleResetPassword';
const token = 'a'.repeat(64);

async function scenario({verifyOk = true, verifyData = {success:true, resetToken:token}, resetOk = true, resetData = {success:true}, verifyStatus = 400, failAt = ''} = {}) {
  const calls = [], toasts = [], loading = [], views = [], resets = [], resend = [];
  const ctx = {
    forgotPasswordEmail: 'fixture@example.invalid',
    toast: v => toasts.push(v),
    t: (k,o) => o?.defaultValue ?? k,
    setIsLoading: v => loading.push(v),
    setActiveView: v => views.push(v),
    setOtpTimer: v => resend.push(v),
    setCanResendOtp: () => {},
    resetPasswordForm: {reset(){resets.push('reset');}, resetField(field){assert.equal(field,'otp');}},
    forgotPasswordForm: {reset(){resets.push('forgot');}},
    fetch: async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({url,body});
      if (url.endsWith('/verify-otp')) {
        if (failAt === 'verify') throw Error('synthetic reply loss ' + token);
        return {ok:verifyOk,status:verifyOk ? 200 : verifyStatus,json:async()=>{
          if (failAt === 'json') throw Error('synthetic malformed response ' + token);
          return verifyData;
        }};
      }
      if (url.endsWith('/reset')) {
        if (failAt === 'reset') throw Error('synthetic reply loss ' + token);
        return {ok:resetOk && body.resetToken === token,json:async()=>{
          if (failAt === 'reset-json') throw Error('synthetic malformed response ' + token);
          return resetOk ? resetData : {error:'synthetic refusal ' + token};
        }};
      }
      throw Error('unexpected mock request');
    },
  };
  await runInNewContext(handler, ctx)({otp:'123456',newPassword:'fixture-password'});
  assert.equal(loading[0],true);
  assert.equal(loading.at(-1),false);
  assert.ok(!JSON.stringify(toasts).includes(token));
  return {calls,toasts,views,resets,resend};
}

test('mounted reset sends exact ephemeral token after verified OTP, then returns to login', async()=>{
  const r = await scenario();
  assert.equal(r.calls.length,2);
  assert.equal(r.calls[1].body.resetToken,token);
  assert.equal(r.calls[1].body.email,'fixture@example.invalid');
  assert.deepEqual(r.views,['login']);
  assert.deepEqual(r.resets,['reset','forgot']);
});
test('missing, malformed or negative proof never submits reset and exposes fresh-code action', async()=>{
  for (const verifyData of [null,{}, {success:true},{success:true,resetToken:null},{success:true,resetToken:'abc'},{success:true,resetToken:'G'.repeat(64)},{success:false,resetToken:token}]) {
    const r = await scenario({verifyData});
    assert.equal(r.calls.length,1);
    assert.equal(r.views.length,0);
    assert.equal(r.toasts.at(-1).variant,'destructive');
    assert.ok(r.resend.includes(0));
  }
});
test('ordinary invalid OTP keeps retry, failed reset cannot claim success', async()=>{
  let r = await scenario({verifyOk:false,verifyData:{error:'fixture '+token}});
  assert.equal(r.calls.length,1);
  assert.equal(r.views.length,0);
  assert.deepEqual(r.resend,[]);
  r = await scenario({resetOk:false});
  assert.equal(r.calls.length,2);
  assert.equal(r.views.length,0);
  assert.equal(r.resets.length,0);
  assert.ok(r.resend.includes(0));
});
test('ambiguous verification or reset reply loss requires fresh explicit code, without another request', async()=>{
  for(const failAt of ['verify','json','reset','reset-json']) {
    const r = await scenario({failAt});
    assert.equal(r.calls.length,failAt.startsWith('reset') ? 2 : 1);
    assert.equal(r.views.length,0);
    assert.ok(r.resend.includes(0));
    assert.equal(r.toasts.at(-1).variant,'destructive');
  }
});

test('HTTP 200 reset with absent or false success is not treated as completion', async()=>{
  for (const resetData of [null,{}, {success:false}, {success:'true'}]) {
    const r = await scenario({resetData});
    assert.equal(r.calls.length,2);
    assert.equal(r.views.length,0);
    assert.ok(r.resend.includes(0));
  }
  const r = await scenario({verifyOk:false,verifyStatus:500});
  assert.equal(r.calls.length,1);
  assert.equal(r.views.length,0);
  assert.ok(r.resend.includes(0));
});
test('mounted server reset-proof responses are marked no-store before issuing proof',()=>{
  const server = readFileSync(new URL('../../server/routes/auth-routes.ts',import.meta.url),'utf8');
  const from = server.indexOf('router.post("/api/auth/forgot-password/verify-otp"');
  const to = server.indexOf('router.post("/api/auth/forgot-password/reset"',from);
  assert.ok(from>=0 && to>from);
  const route = server.slice(from,to);
  assert.ok(route.indexOf('res.setHeader("Cache-Control", "no-store")')>=0);
  assert.ok(route.indexOf('res.setHeader("Cache-Control", "no-store")')<route.indexOf('issueResetToken()'));
});
