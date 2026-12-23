/* eslint-disable @typescript-eslint/no-require-imports -- Standalone CommonJS Playwright harness intentionally resolves runtime-local dependencies with require. */
const {chromium}=require('playwright');
const http=require('http'),fs=require('fs'),path=require('path'),assert=require('assert/strict');
const dist=path.resolve(process.cwd(),'dist/public');
const company='11111111-1111-4111-8111-111111111111',actor='22222222-2222-4222-8222-222222222222';
const jwt=role=>Buffer.from('{"alg":"none"}').toString('base64url')+'.'+Buffer.from(JSON.stringify({userId:actor,companyId:company,role})).toString('base64url')+'.synthetic';
const vars={role:'admin',loginStatus:200,refreshMode:'ok',meMode:'ok',capMode:'ok',counts:new Map()};
const user=()=>({id:actor,name:'Synthetic',email:'test@example.invalid',role:vars.role,planType:'free',credits:0,cookieConsent:false});
const json=(res,data,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(data));};
const sockets=new Set();
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1');const p=u.pathname;vars.counts.set(p,(vars.counts.get(p)||0)+1);
 if(p.startsWith('/api/')){
  if(p==='/api/auth/login')return json(res,vars.loginStatus===200?{token:jwt(vars.role),user:user(),expiresIn:900}:{error:'Invalid login credentials (synthetic)'},vars.loginStatus);
  if(p==='/api/auth/refresh'){if(vars.refreshMode==='held')return;if(vars.refreshMode==='offline'){req.socket.destroy();return;}if(vars.refreshMode==='unavailable')return json(res,{error:'unavailable'},503);if(vars.refreshMode==='invalid')return json(res,{error:'expired'},401);return json(res,{token:jwt(vars.role),expiresIn:900});}
  if(p==='/api/auth/me'){if(vars.meMode==='held')return;if(vars.meMode==='offline'){req.socket.destroy();return;}if(vars.meMode==='unavailable')return json(res,{error:'unavailable'},503);if(vars.meMode==='invalid'||!req.headers.authorization)return json(res,{error:'Authentication required'},401);return json(res,user());}
  if(p==='/api/auth/companies')return json(res,{activeCompanyId:company,companies:[{id:company,name:'Synthetic business',role:'owner'}]});
  if(p==='/api/installer/status')return json(res,{installed:true});
  if(p==='/api/public/platform-languages'||p==='/api/public/analytics-scripts')return json(res,[]);
  if(p==='/api/branding')return json(res,{app_name:'Titan Zero'});
  if(p==='/api/demo-mode/status')return json(res,{isDemoMode:false});
  if(p==='/api/plugins/capabilities'){if(vars.capMode==='held')return;if(vars.capMode==='error')return json(res,{error:'unavailable'},503);return json(res,{success:true,data:{capabilities:{},pluginBundles:{},sipEngine:false,sipEnginesAllowed:[],maxConcurrentSipCalls:0,restApi:false,teamManagement:false}});}
  if(p==='/api/dashboard')return json(res,{userName:'Synthetic',weeklyCallsChart:[],leadDistribution:{hot:0,warm:0,cold:0,lost:0},sentimentDistribution:{positive:0,neutral:0,negative:0}});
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
 {name:'invalid-login',role:'admin',login:true,loginStatus:401,path:'/login'},
 {name:'held-refresh',role:'admin',seed:true,expired:true,path:'/admin',refreshMode:'held'},
 {name:'offline-refresh',role:'user',seed:true,expired:true,path:'/app',refreshMode:'offline'},
 {name:'held-auth-me',role:'admin',seed:true,path:'/admin',meMode:'held'},
 {name:'capability-error-valid-admin',role:'admin',seed:true,path:'/admin',capMode:'error'},
]){
 Object.assign(vars,{role:scenario.role,loginStatus:scenario.loginStatus??200,refreshMode:scenario.refreshMode??'ok',meMode:scenario.meMode??'ok',capMode:scenario.capMode??'ok',counts:new Map()});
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
  if(scenario.name!=='invalid-login'){const target=scenario.role==='admin'?'/api/admin/analytics':'/api/dashboard';for(let i=0;i<20&&!vars.counts.get(target);i++) await page.waitForTimeout(200);assert.ok(vars.counts.get(target),`Expected ${target} request`);}
  if(scenario.name==='offline-refresh'){assert.equal(vars.counts.get('/api/auth/refresh'),1);assert.equal(offlineIntercepts,1);}
  console.log('CASE',scenario.name,'path',new URL(page.url()).pathname,'authMe',vars.counts.get('/api/auth/me')??0,'refresh',vars.counts.get('/api/auth/refresh')??0,'dashboard',vars.counts.get('/api/dashboard')??0,'adminAnalytics',vars.counts.get('/api/admin/analytics')??0,'plugin',vars.counts.get('/api/plugins/capabilities')??0,'errors',errors.slice(0,4),'body',(await page.locator('body').innerText()).slice(0,160));
  assert.equal(errors.length,0,errors.join(';'));
 }catch(e){console.log('FAIL',scenario.name,e.message,'url',page.url(),'errors',errors,'body',(await page.locator('body').innerText().catch(()=>'' )).slice(0,600),'counts',Object.fromEntries(vars.counts));process.exitCode=1;}
 await browser.close();
}
}finally{for(const s of sockets)s.destroy();server.close();}})();
