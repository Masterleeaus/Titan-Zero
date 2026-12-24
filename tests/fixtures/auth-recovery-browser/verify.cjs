/* eslint-disable @typescript-eslint/no-require-imports -- Standalone CommonJS Playwright harness intentionally resolves runtime-local dependencies with require. */
const {chromium}=require('playwright');
const http=require('http'),fs=require('fs'),path=require('path'),assert=require('assert/strict');
const dist=path.resolve(process.cwd(),'dist/public');
const company='11111111-1111-4111-8111-111111111111',actor='22222222-2222-4222-8222-222222222222';
const jwt=role=>Buffer.from('{"alg":"none"}').toString('base64url')+'.'+Buffer.from(JSON.stringify({userId:actor,companyId:company,role})).toString('base64url')+'.synthetic';
const vars={role:'admin',loginStatus:200,refreshMode:'ok',meMode:'ok',capMode:'ok',companyMode:'ok',demoMode:false,counts:new Map()};
const user=()=>({id:actor,name:'Synthetic',email:'test@example.invalid',role:vars.role,planType:'free',credits:0,cookieConsent:false});
const json=(res,data,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(data));};
const sockets=new Set();
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1');const p=u.pathname;vars.counts.set(p,(vars.counts.get(p)||0)+1);
 if(p.startsWith('/api/')){
  if(p==='/api/auth/login')return json(res,vars.loginStatus===200?{token:jwt(vars.role),user:user(),expiresIn:900}:{error:'Invalid login credentials (synthetic)'},vars.loginStatus);
  if(p==='/api/auth/refresh'){if(vars.refreshMode==='held')return;if(vars.refreshMode==='offline'){req.socket.destroy();return;}if(vars.refreshMode==='unavailable')return json(res,{error:'unavailable'},503);if(vars.refreshMode==='invalid')return json(res,{error:'expired'},401);return json(res,{token:jwt(vars.role),expiresIn:900});}
  if(p==='/api/auth/me'){if(vars.meMode==='held')return;if(vars.meMode==='offline'){req.socket.destroy();return;}if(vars.meMode==='unavailable')return json(res,{error:'unavailable'},503);if(vars.meMode==='invalid'||!req.headers.authorization)return json(res,{error:'Authentication required'},401);return json(res,user());}
  if(p==='/api/auth/companies'){if(vars.companyMode==='held')return;if(vars.companyMode==='suspended'||vars.companyMode==='deleted')return json(res,{error:'Company access unavailable'},403);if(vars.companyMode==='missing')return json(res,{activeCompanyId:null,companies:[]});if(vars.companyMode==='wrong')return json(res,{activeCompanyId:actor,companies:[{id:actor,role:'owner'}]});return json(res,{activeCompanyId:company,companies:[{id:company,name:'Synthetic business',role:vars.companyMode==='member'?'member':'owner'}]});}
  if(p==='/api/installer/status')return json(res,{installed:true});
  if(p==='/api/public/platform-languages'||p==='/api/public/analytics-scripts')return json(res,[]);
  if(p==='/api/branding')return json(res,{app_name:'Titan Zero'});
  if(p==='/api/demo-mode/status')return json(res,{error:'optional internal module absent'},404);
  if(p==='/api/auth/dashboard-mode'){if(vars.demoMode==='held')return;if(vars.demoMode==='error')return json(res,{error:'unavailable'},503);return json(res,{enabled:vars.demoMode===true});}
  if(p==='/api/plugins/capabilities'){if(vars.capMode==='held')return;if(vars.capMode==='error')return json(res,{error:'unavailable'},503);return json(res,{success:true,data:{capabilities:{},pluginBundles:{},sipEngine:false,sipEnginesAllowed:[],maxConcurrentSipCalls:0,restApi:false,teamManagement:false}});}
  if(p==='/api/dashboard')return json(res,{recentCalls:[{phoneNumber:'synthetic-forbidden-old-call'}]},410);
  if(p==='/api/admin/analytics')return json(res,{totalUsers:0,totalCampaigns:0,totalCalls:0,successRate:0,qualifiedLeads:0,activeUsers:0,proPlanUsers:0,freePlanUsers:0,growthData:[]});
  if(p==='/api/admin/settings')return json(res,{});
  if(p.includes('contacts')||p.includes('notifications')||p.includes('plans'))return json(res,[]);
  return json(res,{},404);
 }
 const rel=p.startsWith('/assets/')?p.slice(1):'index.html';const file=path.join(dist,rel);if(!fs.existsSync(file)){res.writeHead(404);res.end();return;}
 const ext=path.extname(file);res.writeHead(200,{'content-type':ext==='.js'?'application/javascript':ext==='.css'?'text/css':'text/html'});fs.createReadStream(file).pipe(res);
});server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
try{
for(const scenario of [
 {name:'admin-login',role:'admin',login:true,path:'/admin',capMode:'ok'},
 {name:'user-login',role:'user',login:true,path:'/app',capMode:'held'},
 {name:'native-member',role:'user',seed:true,path:'/app',companyMode:'member'},
 {name:'native-missing-company',role:'user',seed:true,path:'/app',companyMode:'missing'},
 {name:'native-suspended-actor',role:'user',seed:true,path:'/app',companyMode:'suspended'},
 {name:'native-deleted-actor',role:'user',seed:true,path:'/app',companyMode:'deleted'},
 {name:'native-wrong-company',role:'user',seed:true,path:'/app',companyMode:'wrong'},
 {name:'native-held-company',role:'user',seed:true,path:'/app',companyMode:'held'},
 {name:'native-demo',role:'user',seed:true,path:'/app',demoMode:true},
 {name:'native-mode-held',role:'user',seed:true,path:'/app',demoMode:'held'},
 {name:'native-mode-error',role:'user',seed:true,path:'/app',demoMode:'error'},
 {name:'invalid-login',role:'admin',login:true,loginStatus:401,path:'/login'},
 {name:'held-refresh',role:'admin',seed:true,expired:true,path:'/admin',refreshMode:'held'},
 {name:'offline-refresh',role:'user',seed:true,expired:true,path:'/app',refreshMode:'offline'},
 {name:'held-auth-me',role:'admin',seed:true,path:'/admin',meMode:'held'},
 {name:'capability-error-valid-admin',role:'admin',seed:true,path:'/admin',capMode:'error'},
]){
 Object.assign(vars,{role:scenario.role,loginStatus:scenario.loginStatus??200,refreshMode:scenario.refreshMode??'ok',meMode:scenario.meMode??'ok',capMode:scenario.capMode??'ok',companyMode:scenario.companyMode??'ok',demoMode:scenario.demoMode??false,counts:new Map()});
 const browser=await chromium.launch({executablePath:process.env.AUTH_BROWSER_EXECUTABLE || undefined,headless:true,args:['--no-sandbox','--disable-gpu','--single-process']});const page=await browser.newPage();
 // Count logical fetch attempts at the browser boundary: Chromium may retry a destroyed TCP socket.
 let offlineIntercepts=0;await page.route('**/*',r=>{if(!r.request().url().startsWith(base+'/'))return r.abort();if(r.request().url()===base+'/api/auth/refresh'&&vars.refreshMode==='offline'){offlineIntercepts++;return r.abort('internetdisconnected');}return r.continue();});let errors=[];page.on('pageerror',e=>errors.push(e.message));
 if(scenario.seed)await page.addInitScript(({token,expired,user})=>{if(!sessionStorage.seeded){localStorage.setItem('auth_token',token);localStorage.setItem('token_expiry',String(Date.now()+(expired?-10000:900000)));localStorage.setItem('last_activity',String(Date.now()));localStorage.setItem('user',JSON.stringify(user));sessionStorage.seeded='1';}},{token:jwt(scenario.role),expired:scenario.expired,user:user()});
 try{
  await page.goto(base+(scenario.login?'/login':scenario.path),{waitUntil:'domcontentloaded',timeout:30000});
  if(scenario.login){await page.locator('[data-testid=input-login-email]').fill('test@example.invalid');await page.locator('[data-testid=input-login-password]').fill('SyntheticPass123');await page.locator('[data-testid=button-login-submit]').click();}
  if(scenario.name==='invalid-login'){await page.waitForTimeout(1800);assert.equal(new URL(page.url()).pathname,'/login');assert.match(await page.locator('body').innerText(),/invalid|incorrect|login failed|sign-in/i);}
  else if(scenario.name==='held-refresh'||scenario.name==='offline-refresh'||scenario.name==='held-auth-me'){
   await page.locator('[data-testid=auth-recovery]').waitFor({timeout:22000});assert.ok(await page.evaluate(()=>localStorage.getItem('auth_token')));assert.equal(vars.counts.get('/api/auth/refresh')??0,scenario.name==='held-auth-me'||scenario.name==='offline-refresh'?0:1);if(scenario.name==='offline-refresh')assert.equal(offlineIntercepts,1);
   vars.refreshMode='ok';vars.meMode='ok';await page.locator('[data-testid=auth-retry]').click();await page.locator('nav[aria-label="Titan Zero modes"]').waitFor({timeout:12000});assert.equal(new URL(page.url()).pathname,scenario.path);assert.equal(await page.locator('[data-testid=auth-recovery]').count(),0);
  }else{
   await page.locator('nav[aria-label="Titan Zero modes"]').waitFor({timeout:20000});assert.equal(new URL(page.url()).pathname,scenario.path);assert.equal(await page.locator('[data-testid=auth-recovery]').count(),0);
  }
  if(scenario.name!=='invalid-login'){
   const target=scenario.role==='admin'?'/api/admin/analytics':'/api/auth/companies';
   for(let i=0;i<20&&!vars.counts.get(target);i++) await page.waitForTimeout(200);assert.ok(vars.counts.get(target),`Expected ${target} request`);
   if(scenario.role==='user'){
    const expected=scenario.companyMode==='held'?'dashboard-company-check':scenario.companyMode&&scenario.companyMode!=='member'?'dashboard-company-required':scenario.demoMode==='held'?'dashboard-mode-check':scenario.demoMode==='error'?'dashboard-mode-required':scenario.demoMode?'dashboard-demo-held':'native-business-dashboard';
    await page.getByTestId(expected).waitFor({timeout:12000});
    if(expected!=='native-business-dashboard'){
     assert.equal(await page.getByTestId('business-overview').count(),0);
     assert.equal(await page.getByTestId('business-home-shortcuts').count(),0);
     assert.equal(await page.getByTestId('desk-cockpit').count(),0);
     for (const [path,count] of vars.counts) if(path.startsWith('/api/chatbot/bookings')||path.startsWith('/api/desk/')||path==='/api/workforce/activity'||path==='/api/workforce/review-inbox')assert.equal(count,0,'No business record calls before dashboard admission: '+path);
    }else{await page.getByTestId('business-home-shortcuts').waitFor();assert.equal(await page.getByTestId('business-overview').count(),scenario.companyMode==='member'?0:1);}
   }
  }
  assert.equal(vars.counts.get('/api/dashboard')??0,0,'retired user-wide dashboard must never be requested');
  if(scenario.name==='offline-refresh'){assert.equal(vars.counts.get('/api/auth/refresh'),1);assert.equal(offlineIntercepts,1);}
  console.log('CASE',scenario.name,'path',new URL(page.url()).pathname,'authMe',vars.counts.get('/api/auth/me')??0,'refresh',vars.counts.get('/api/auth/refresh')??0,'dashboard',vars.counts.get('/api/dashboard')??0,'adminAnalytics',vars.counts.get('/api/admin/analytics')??0,'plugin',vars.counts.get('/api/plugins/capabilities')??0,'errors',errors.slice(0,4),'body',(await page.locator('body').innerText()).slice(0,160));
  assert.equal(errors.length,0,errors.join(';'));
 }catch(e){console.log('FAIL',scenario.name,e.message,'url',page.url(),'errors',errors,'body',(await page.locator('body').innerText().catch(()=>'' )).slice(0,600),'counts',Object.fromEntries(vars.counts));process.exitCode=1;}
 await browser.close();
}
}finally{for(const s of sockets)s.destroy();server.close();}})();
