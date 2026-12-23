/* eslint-disable @typescript-eslint/no-require-imports -- Standalone CommonJS Playwright harness intentionally resolves runtime-local dependencies with require. */
// Real React LoginPage/TwoStepSignIn mounted in a small browser bundle; only loopback mocks.
const { chromium } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const bundle = fs.readFileSync(process.env.TWO_STEP_BROWSER_BUNDLE || '/tmp/pair-two-step-browser.js');
const token = 'a'.repeat(64), key = 'A'.repeat(32);
const session = { token:'synthetic-access-token', user:{id:'synthetic-user',role:'admin',name:'Synthetic',email:'synthetic@example.test'}, expiresIn:900 };
const backupCodes = Array.from({length:10},(_,i)=>'AAAAA-AAAA'+'ABCDEFGHJK'[i]);
const vars = { login:'verify', verify:'ok', setup:'ok', finish:'ok', verifyCalls:0 };
const json=(res,body,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(body));};
const sockets=new Set();
const server=http.createServer((req,res)=>{
  const path=new URL(req.url,'http://127.0.0.1').pathname;
  if(path==='/bundle.js'){res.writeHead(200,{'content-type':'text/javascript'});res.end(bundle);return;}
  if(path==='/api/auth/login'){
    if(vars.login==='closed')return json(res,{code:'TWO_STEP_UNAVAILABLE',error:'untrusted-body-marker'},403);
    if(vars.login==='unknown')return json(res,{code:'unknown',error:'untrusted-body-marker'},403);
    return json(res,{twoStepRequired:true,mode:vars.login,challengeToken:token,expiresIn:300});
  }
  if(path==='/api/auth/two-step/verify'){
    vars.verifyCalls++;
    if(vars.verify==='held')return;
    if(vars.verify==='expired')return json(res,{code:'TWO_STEP_CHALLENGE_INVALID',error:'untrusted-body-marker'},401);
    if(vars.verify==='bad')return json(res,{code:'TWO_STEP_BAD_CODE',error:'untrusted-body-marker'},401);
    return json(res,session);
  }
  if(path==='/api/auth/two-step/enrol/start'){
    return json(res,{secret:key,otpauthUrl:vars.setup==='bad'?'javascript:alert(1)':'otpauth://totp/Synthetic?secret='+key});
  }
  if(path==='/api/auth/two-step/enrol/finish'){
    return json(res,{...session,backupCodes:vars.finish==='bad'?['bad']:backupCodes});
  }
  if(path==='/api/branding')return json(res,{app_name:'Titan Zero'});
  if(path.startsWith('/api/'))return json(res,{});
  res.writeHead(200,{'content-type':'text/html'});res.end('<!doctype html><html><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port;
 async function scenario(name,run){
   Object.assign(vars,{login:'verify',verify:'ok',setup:'ok',finish:'ok',verifyCalls:0});
   const browser=await chromium.launch({headless:true,executablePath:process.env.AUTH_BROWSER_EXECUTABLE||undefined,args:['--no-sandbox','--disable-gpu','--single-process']});
   const page=await browser.newPage();
   const errors=[];
   page.on('pageerror',error=>errors.push(error.name));
   await page.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
   try{await run(page);assert.deepEqual(errors,[]);console.log('PASS',name);}
   finally{await browser.close();}
 }
 const login=async page=>{
   await page.goto(base+'/login');
   await page.getByTestId('input-login-email').fill('synthetic@example.test');
   await page.getByTestId('input-login-password').fill('synthetic-pass');
   await page.getByTestId('button-login-submit').click();
 };
 const enter=async page=>{
   await page.getByTestId('input-two-step-code').fill('123456');
   await page.getByTestId('button-two-step-verify').click();
 };
 try {
   await scenario('known 403 code fixed recovery wording',async page=>{
     vars.login='closed';await login(page);
     await page.getByTestId('login-error').waitFor();
     assert.match(await page.getByTestId('login-error').innerText(),/restore the configured encryption key/);
     assert.doesNotMatch(await page.locator('body').innerText(),/untrusted-body-marker/);
     assert.equal(new URL(page.url()).pathname,'/login');
   });
   await scenario('unknown 403 remains generic',async page=>{
     vars.login='unknown';await login(page);await page.getByTestId('login-error').waitFor();
     assert.match(await page.getByTestId('login-error').innerText(),/Sign-in is not permitted/);
     assert.doesNotMatch(await page.locator('body').innerText(),/untrusted-body-marker/);
   });
   await scenario('blocked tab challenge storage prevents navigation',async page=>{
     await page.addInitScript(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='twoStepChallenge')throw Error('synthetic blocked');return original.call(this,k,v);};});
     await login(page);await page.getByTestId('login-error').waitFor();
     assert.match(await page.getByTestId('login-error').innerText(),/could not save the two-step/);
     assert.equal(new URL(page.url()).pathname,'/login');
   });
   await scenario('verified one-use challenge retries only browser storage, not MFA',async page=>{
     await page.addInitScript(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='auth_token'&&!window.allowWrite)throw Error('synthetic blocked');return original.call(this,k,v);};});
     await login(page);await page.waitForURL(base+'/two-step');
     await enter(page);await page.getByTestId('text-two-step-error').waitFor();
     assert.match(await page.getByTestId('text-two-step-error').innerText(),/could not save the verified session/);
     assert.equal(vars.verifyCalls,1);
     assert.equal(await page.evaluate(()=>localStorage.getItem('auth_token')),null);
     await page.evaluate(()=>{window.allowWrite=true;});
     await page.getByTestId('button-two-step-continue').click();await page.waitForURL(base+'/admin');
     assert.equal(vars.verifyCalls,1);
   });
   await scenario('held verification bounded, no auto retry, explicit retry succeeds',async page=>{
     vars.verify='held';await login(page);await page.waitForURL(base+'/two-step');
     await enter(page);await page.getByTestId('text-two-step-error').waitFor({timeout:21000});
     assert.match(await page.getByTestId('text-two-step-error').innerText(),/timed out/);
     assert.equal(vars.verifyCalls,1);
     vars.verify='ok';await enter(page);await page.waitForURL(base+'/admin');
     assert.equal(vars.verifyCalls,2);
   });
   await scenario('setup URL and backup codes validated before displaying or navigating',async page=>{
     vars.login='enrol';vars.setup='bad';await login(page);await page.waitForURL(base+'/two-step');
     await page.getByTestId('button-two-step-enrol-start').click();await page.getByTestId('text-two-step-error').waitFor();
     assert.equal(await page.getByTestId('link-two-step-otpauth').count(),0);
     vars.setup='ok';await page.getByTestId('button-two-step-enrol-start').click();await page.getByTestId('link-two-step-otpauth').waitFor();
     vars.finish='bad';await page.getByTestId('input-two-step-code').fill('123456');await page.getByTestId('button-two-step-enrol-finish').click();
     await page.getByTestId('text-two-step-error').waitFor();
     assert.equal(await page.getByTestId('list-backup-codes').count(),0);
     assert.equal(new URL(page.url()).pathname,'/two-step');
     vars.finish='ok';await page.getByTestId('button-two-step-enrol-finish').click();
     await page.getByTestId('list-backup-codes').waitFor();assert.equal(await page.getByTestId('list-backup-codes').locator('li').count(),10);
     assert.equal(await page.evaluate(()=>localStorage.getItem('auth_token')),null);
     await page.getByTestId('button-two-step-continue').click();await page.waitForURL(base+'/admin');
   });
   await scenario('expired challenge returns to login',async page=>{
     vars.verify='expired';await login(page);await page.waitForURL(base+'/two-step');await enter(page);await page.waitForURL(base+'/login');
   });
   console.log('MFA_BROWSER_RECOVERY_OK');
 } finally {for(const s of sockets)s.destroy();server.close();}
})().catch(error=>{console.error('MFA_BROWSER_RECOVERY_FAIL',error.message);process.exitCode=1;});
