import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { withAuthDeadline } from '../../client/src/lib/auth-transport.ts';
import { passwordResetRequest, requiresFreshResetProof, definitiveResetRefusal, RESET_CODE_COPY, RESET_UNCERTAIN_COPY } from '../../client/src/lib/password-reset-flow.ts';

const source = readFileSync(new URL('../../client/src/pages/LoginPage.tsx', import.meta.url), 'utf8');
const start = source.indexOf('  const requestPasswordReset =');
const end = source.indexOf('  const getCardTitle =', start);
assert.ok(start >= 0 && end > start);
const handler = stripTypeScriptTypes(source.slice(start, end)) + '\n({handleResetPassword,handleForgotPasswordSubmit,handleResendForgotPasswordOTP})';
const token = 'a'.repeat(64);
const data = {otp:'123456',newPassword:'fixture-password'};
const good = {status:200,body:{success:true}};
const proof = {status:200,body:{success:true,resetToken:token}};
const held = () => new Promise(()=>{});
function scenario({verify=proof,reset=good,send=good,failAt='',timer=0}={}) {
  const calls=[],toasts=[],loading=[],views=[],resets=[],resend=[],emailFields=[],codeFields=[];
  const flight={current:false};
  const ctx={
    isLoading:false,resetInFlight:flight,otpTimer:timer,forgotPasswordEmail:'fixture@example.invalid',
    requiresFreshResetProof, definitiveResetRefusal, RESET_CODE_COPY, RESET_UNCERTAIN_COPY,
    passwordResetRequest:(path,payload)=>passwordResetRequest(path,payload,ctx.fetch,fn=>withAuthDeadline(fn,25)),
    toast:v=>toasts.push(v),t:(k,o)=>o?.defaultValue??k,
    setIsLoading:v=>loading.push(v),setActiveView:v=>views.push(v),setOtpTimer:v=>resend.push(v),setCanResendOtp:v=>codeFields.push(v),
    setForgotPasswordEmail:v=>emailFields.push(v),
    resetPasswordForm:{reset(){resets.push('reset');},resetField(field){assert.equal(field,'otp');resets.push('otp');}},
    forgotPasswordForm:{reset(){resets.push('forgot');}},
    loginForm:{setValue(field,value){assert.equal(field,'email');emailFields.push(value);}},
    fetch:async(url,options)=>{
      const body=JSON.parse(options.body);
      const kind=url.endsWith('/verify-otp')?'verify':url.endsWith('/reset')?'reset':url.endsWith('/send-otp')?'send':null;
      assert.ok(kind);calls.push({kind,body,signal:options.signal});
      assert.equal(options.cache,'no-store');assert.equal(options.redirect,'error');assert.equal(options.credentials,'same-origin');
      if(failAt===kind+'-header')return held();
      if(failAt===kind+'-throw')throw Error('synthetic loss '+token);
      const r=kind==='verify'?verify:kind==='reset'?reset:send;
      return {ok:r.status>=200&&r.status<300,status:r.status,json:async()=>{
        if(failAt===kind+'-body')return held();
        if(failAt===kind+'-json')throw Error('synthetic malformed '+token);
        return r.body;
      }};
    },
  };
  const api=runInNewContext(handler,ctx);
  return {api,calls,toasts,loading,views,resets,resend,emailFields,codeFields,flight};
}
async function resetScenario(options={}) {const r=scenario(options);await r.api.handleResetPassword(data);checkFinished(r);return r;}
function checkFinished(r){assert.deepEqual(r.loading,[true,false]);assert.equal(r.flight.current,false);assert.ok(!JSON.stringify(r.toasts).includes(token));}
function fresh(r,requests=1){assert.equal(r.calls.length,requests);assert.deepEqual(r.views,[]);assert.ok(r.resend.includes(0));assert.equal(r.toasts.at(-1).variant,'destructive');}
function uncertain(r){assert.equal(r.calls.length,2);assert.deepEqual(r.views,['login']);assert.deepEqual(r.resets,['reset','forgot']);assert.equal(r.toasts.at(-1).variant,'destructive');assert.match(r.toasts.at(-1).description,/could not confirm whether your password changed/);assert.equal(r.emailFields.at(-1),'fixture@example.invalid');}

test('verified OTP passes exact ephemeral token once and returns to login',async()=>{
  const r=await resetScenario();assert.equal(r.calls.length,2);assert.equal(r.calls[1].body.resetToken,token);assert.equal(r.calls[1].body.email,'fixture@example.invalid');assert.equal(r.calls[1].body.newPassword,data.newPassword);assert.deepEqual(r.views,['login']);assert.deepEqual(r.resets,['reset','forgot']);assert.equal(r.toasts.at(-1).title,'loginPage.toasts.passwordReset');
});
test('simultaneous reset events cannot consume or dispatch twice',async()=>{const r=scenario();await Promise.all([r.api.handleResetPassword(data),r.api.handleResetPassword(data)]);checkFinished(r);assert.deepEqual(r.calls.map(x=>x.kind),['verify','reset']);});
test('missing or malformed proof never dispatches reset',async()=>{for(const body of [null,{}, {success:true},{success:true,resetToken:null},{success:true,resetToken:'abc'},{success:true,resetToken:'G'.repeat(64)},{success:false,resetToken:token}])fresh(await resetScenario({verify:{status:200,body}}));});
test('incorrect OTP preserves normal retry; expired/missing/unavailable proof requires explicit fresh code',async()=>{const invalid=await resetScenario({verify:{status:400,body:{error:'Invalid verification code. 2 attempts remaining.'}}});assert.equal(invalid.calls.length,1);assert.deepEqual(invalid.views,[]);assert.deepEqual(invalid.resend,[]);for(const verify of [{status:404,body:{}},{status:500,body:{}},...['Verification code has expired. Please request a new code.','Too many incorrect attempts. Please request a new code.','Verification code is no longer available. Please request a new code.'].map(error=>({status:400,body:{error}}))])fresh(await resetScenario({verify}));});
test('held verification headers/body abort and recover without reset dispatch',async()=>{for(const failAt of ['verify-header','verify-body','verify-json','verify-throw']){const r=await resetScenario({failAt});fresh(r);if(failAt.endsWith('header')||failAt.endsWith('body'))assert.equal(r.calls[0].signal.aborted,true);}});
test('lost or malformed final write response is not success and is never replayed',async()=>{for(const failAt of ['reset-header','reset-body','reset-json','reset-throw']){const r=await resetScenario({failAt});uncertain(r);if(failAt.endsWith('header')||failAt.endsWith('body'))assert.equal(r.calls[1].signal.aborted,true);}});
test('false or missing reset success and unexpected errors are uncertain, not failure proof',async()=>{for(const body of [null,{}, {success:false},{success:'true'}])uncertain(await resetScenario({reset:{status:200,body}}));for(const status of [400,500,503])uncertain(await resetScenario({reset:{status,body:{error:'synthetic refusal '+token}}}));});
test('exact definitive pre-write server refusals expose a fresh-code action',async()=>{for(const error of ['Email, reset token and new password are required','Password must be at least 6 characters','Password reset session expired. Please start over.'])fresh(await resetScenario({reset:{status:400,body:{error}}}),2);fresh(await resetScenario({reset:{status:404,body:{error:'User not found'}}}),2);});
test('send and resend are single-flight, with truthful conditional acknowledgement',async()=>{for(const resend of [false,true]){const r=scenario();const invoke=()=>resend?r.api.handleResendForgotPasswordOTP():r.api.handleForgotPasswordSubmit({email:'fixture@example.invalid'});await Promise.all([invoke(),invoke()]);checkFinished(r);assert.equal(r.calls.length,1);assert.deepEqual(r.views,['reset-password']);assert.match(r.toasts.at(-1).description,/If an account exists/);assert.deepEqual(r.resend,[300]);}});
test('send/resend headers, body or acknowledgement uncertainty remain bounded with no replay',async()=>{for(const failAt of ['send-header','send-body','send-json','send-throw','']){const r=scenario({failAt,send:{status:200,body:{success:false}}});await r.api.handleForgotPasswordSubmit({email:'fixture@example.invalid'});checkFinished(r);assert.equal(r.calls.length,1);assert.deepEqual(r.views,['reset-password']);assert.match(r.toasts.at(-1).description,/could not confirm/);if(failAt.endsWith('header')||failAt.endsWith('body'))assert.equal(r.calls[0].signal.aborted,true);}const r=scenario({timer:10});await r.api.handleResendForgotPasswordOTP();assert.deepEqual(r.calls,[]);});
test('recovery view navigation is guarded against switching during an active attempt',()=>{assert.match(source,/disabled=\{isLoading\}\s+onClick=\{\(\) => \{ if \(!resetInFlight\.current\) setActiveView\("login"\); \}\}/);assert.match(source,/if \(resetInFlight\.current\) return;\s+setActiveView\("forgot-password"\)/);});
test('mounted server reset-proof responses are marked no-store before issuing proof',()=>{
  const server=readFileSync(new URL('../../server/routes/auth-routes.ts',import.meta.url),'utf8');
  const from=server.indexOf('router.post("/api/auth/forgot-password/verify-otp"');const to=server.indexOf('router.post("/api/auth/forgot-password/reset"',from);assert.ok(from>=0&&to>from);const route=server.slice(from,to);assert.ok(route.indexOf('res.setHeader("Cache-Control", "no-store")')>=0);assert.ok(route.indexOf('res.setHeader("Cache-Control", "no-store")')<route.indexOf('issueResetToken()'));
});
