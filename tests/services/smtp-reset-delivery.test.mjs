import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import express from 'express';
import nodemailer from 'nodemailer';

globalThis.smtpTestSettings = {};
globalThis.smtpTestLogs = [];
const stub = `
const DATA = src => 'data:text/javascript,' + encodeURIComponent(src);
export async function resolve(specifier, context, nextResolve) {
 if (/(^|\\/)storage$/.test(specifier)) return {url: DATA('export const storage = { getGlobalSetting: async key => key in globalThis.smtpTestSettings ? { value: globalThis.smtpTestSettings[key] } : null, getEmailTemplate: async () => null };'), shortCircuit:true};
 if (/(^|\\/)utils\\/logger$/.test(specifier)) return {url: DATA('export const logger = Object.fromEntries(["info","warn","error","debug"].map(level=>[level,(...args)=>globalThis.smtpTestLogs.push([level,...args])]));'), shortCircuit:true};
 return nextResolve(specifier,context);
}
`;
register('data:text/javascript,'+encodeURIComponent(stub));
const envKeys = ['SMTP_HOST','SMTP_PORT','SMTP_USER','SMTP_PASS','SMTP_FROM','SMTP_FROM_EMAIL'];
const before = Object.fromEntries(envKeys.map(key=>[key, process.env[key]]));
const originalCreateTransport = nodemailer.createTransport;
let mode = 'accept', created = [], submitted = [];
nodemailer.createTransport = (options) => {
 created.push(options);
 return {
  close() {},
  verify: async () => { if(mode==='reject') throw Object.assign(new Error('SYNTHETIC-SECRET'),{code:'EAUTH'}); return true; },
  sendMail: async opts => {
   submitted.push(opts);
   if(mode==='reject') throw Object.assign(new Error('SYNTHETIC-SECRET'),{code:'EAUTH'});
   return {accepted: mode==='empty' ? [] : [opts.to], rejected: mode==='empty' ? [opts.to] : [], messageId:'test-id'};
  },
 };
};
for(const key of envKeys) delete process.env[key];
const { EmailService } = await import('../../server/services/email-service.ts');
const { resolveSmtpConfiguration } = await import('../../server/services/smtp-configuration.ts');
const { createPasswordResetRequestHandler } = await import('../../server/routes/password-reset-request.ts');
const { verifyOtpCode } = await import('../../server/routes/otp-codes.ts');
const syntheticEnv = {host:'env.example.test',port:'587',user:'sender@example.test',pass:'SYNTHETIC-SECRET'};
test.after(()=>{nodemailer.createTransport=originalCreateTransport; for(const k of envKeys) if(before[k]===undefined) delete process.env[k]; else process.env[k]=before[k];});

test('configuration is one complete source; partial DB never mixes with environment and ports are strict',()=>{
 assert.equal(resolveSmtpConfiguration({host:'different.test'},syntheticEnv).config.host,'env.example.test');
 assert.equal(resolveSmtpConfiguration({host:'different.test',port:'587oops',user:'x',pass:'x'},{}).config,null);
 const db={host:'db.example.test',port:465,user:'db@example.test',pass:'  literal-pass  '};
 const r=resolveSmtpConfiguration(db,syntheticEnv);
 assert.equal(r.status.source,'database');assert.equal(r.config.pass,'  literal-pass  ');assert.equal(r.config.port,465);
 assert.equal('pass' in r.status,false);
});

test('email service honors 587 STARTTLS, 465 implicit TLS and never claims missing/rejected SMTP accepted',async()=>{
 const svc=new EmailService();
 assert.equal(svc.getSmtpStatus().configured,false);
 assert.equal((await svc.sendPasswordResetEmail('customer@example.test','123456')).success,false);
 assert.equal(submitted.length,0);
 Object.assign(process.env,{SMTP_HOST:syntheticEnv.host,SMTP_PORT:syntheticEnv.port,SMTP_USER:syntheticEnv.user,SMTP_PASS:syntheticEnv.pass});
 globalThis.smtpTestSettings={smtp_host:'partial-db.test'};
 assert.equal(await svc.reinitializeFromDatabase(),true);
 assert.equal(svc.getSmtpStatus().source,'environment');
 assert.equal(created.at(-1).host,syntheticEnv.host);assert.equal(created.at(-1).secure,false);assert.equal(created.at(-1).requireTLS,true);assert.equal(created.at(-1).tls.rejectUnauthorized,true);
 globalThis.smtpTestSettings={smtp_host:'db.example.test',smtp_port:465,smtp_username:'db@example.test',smtp_password:'SYNTHETIC-SECRET'};
 assert.equal(await svc.reinitializeFromDatabase(),true);
 assert.equal(svc.getSmtpStatus().source,'database');assert.equal(created.at(-1).secure,true);assert.equal(created.at(-1).requireTLS,false);
 mode='reject';globalThis.smtpTestLogs=[];
 assert.equal((await svc.sendPasswordResetEmail('customer@example.test','123456')).success,false);
 assert.equal(globalThis.smtpTestLogs.some(l=>l[1].includes('accepted by SMTP relay')),false);
 assert.equal(JSON.stringify(globalThis.smtpTestLogs).includes('SYNTHETIC-SECRET'),false);
 assert.equal(JSON.stringify(globalThis.smtpTestLogs).includes('123456'),false);
 mode='empty';assert.equal((await svc.sendPasswordResetEmail('customer@example.test','123456')).success,false);
 mode='accept';assert.equal((await svc.sendPasswordResetEmail('customer@example.test','123456')).success,true);
 for(const k of envKeys) delete process.env[k];
 globalThis.smtpTestSettings={smtp_host:'partial-only.example.test'};
 assert.equal(await svc.reinitializeFromDatabase(),false);assert.equal(svc.getSmtpStatus().configured,false);
});

test('actual mounted reset request is identical for known, unknown, throttled, rejected, thrown, accepted; hashes OTP and no private log data',async()=>{
 const known='known@example.test', unknown='unknown@example.test';
 let sends=0, count=0, delivery='accept', records=[];
 const app=express();app.use(express.json());
 app.post('/api/auth/forgot-password/send-otp',createPasswordResetRequestHandler({
  getUser:async email=>email===known?{name:'Synthetic'}:null,
  getExpiryMinutes:async()=>5,
  countOtpsSince:async()=>count,
  createOtp:async input=>{records.push(input);},
  send:async(email,otp)=>{
   sends++;assert.equal(email,known);assert.equal(verifyOtpCode({email,presented:otp,stored:records.at(-1).otpCode}),true);
   assert.notEqual(records.at(-1).otpCode,otp);
   if(delivery==='throw') throw new Error('SYNTHETIC-SECRET');
   return {success:delivery==='accept'};
  }
 }));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 async function ask(email) {const r=await fetch(`http://127.0.0.1:${server.address().port}/api/auth/forgot-password/send-otp`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email})});return {status:r.status,cache:r.headers.get('cache-control'),body:await r.json()};}
 try {
  globalThis.smtpTestLogs=[];
  const expected=await ask(unknown);
  assert.equal(expected.status,200);assert.equal(expected.cache,'no-store');assert.equal(sends,0);
  delivery='reject';assert.deepEqual(await ask(known),expected);
  assert.equal(globalThis.smtpTestLogs.some(l=>l[1].includes('not accepted')),true);
  delivery='throw';assert.deepEqual(await ask(known),expected);
  delivery='accept';assert.deepEqual(await ask(known),expected);
  assert.equal(globalThis.smtpTestLogs.some(l=>l[1].includes('accepted by SMTP relay')),true);
  count=3;assert.deepEqual(await ask(known),expected);assert.equal(sends,3);
  const logs=JSON.stringify(globalThis.smtpTestLogs);
  assert.equal(logs.includes(known),false);assert.equal(logs.includes('SYNTHETIC-SECRET'),false);
 } finally {await new Promise(resolve=>server.close(resolve));}
});
