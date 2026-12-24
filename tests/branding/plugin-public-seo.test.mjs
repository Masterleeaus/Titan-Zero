import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import express from 'express';
import { transform } from 'esbuild';
import { PUBLIC_MARKETING_ORIGIN, PUBLIC_PLUGIN_MARKETING_PATHS, PUBLIC_MARKETING_PATHS, PUBLIC_CLEANING_MARKETING_PATHS, PUBLIC_ARTICLE_MARKETING_PATHS, HELD_COMMERCIAL_MARKETING_PATHS, HELD_CLEANING_MARKETING_PATHS, isIndexableMarketingPath, isUnapprovedPluginMarketingPath, isUnapprovedPluginSitemapUrl, normalizeMarketingSitemapUrl, resolvePublicPluginMarketingSeo } from '../../shared/public-plugin-pages.ts';
import { isPrivateInvoicePage, isSensitiveInvoicePath } from '../../server/utils/redact-webhook-path.ts';
const root = fileURLToPath(new URL('../../', import.meta.url));
const read = name => readFileSync(path.join(root, name), 'utf8');
const prefix = '/plugins/scheduling-enquiries-manager';
const approved = ['/plugins', prefix, ...['free','compatibility','installation','faq'].map(s => `${prefix}/${s}`)];
const prohibited = ["/blog/unknown", ...HELD_COMMERCIAL_MARKETING_PATHS, "/privacy", "/terms", "/cookies", "/about", "/cleaning/services/unknown", "/cleaning/tools/unknown", ...HELD_CLEANING_MARKETING_PATHS, `${prefix}/privacy`, `${prefix}/terms`, `${prefix}/unknown`, '/plugins/unreleased', '/%70lugins/unreleased'];
const articles = ["start-a-cleaning-business-first-customer","cleaning-quotes-clear-scope-pricing","expand-cleaning-business-new-service","commercial-cleaning-recurring-quality","cleaning-staff-training-job-readiness","cleaning-job-costing-learn-from-actuals"].map(s=>"/blog/"+s);
const fixtureToken = 'SYNTHETIC_PRIVATE_INVOICE_PATH_ONLY';

test('one exact factual whitelist and unapproved legal/unknown/encoded plugin paths excluded', () => {
 assert.equal(PUBLIC_MARKETING_ORIGIN,"https://titanzero.io");
 assert.deepEqual(PUBLIC_PLUGIN_MARKETING_PATHS, approved);
 assert.equal(isIndexableMarketingPath("/scheduling-enquiries-terms"),false);
 for (const p of approved) {
  const meta = resolvePublicPluginMarketingSeo(p, "https://titanzero.io");
  assert.equal(meta.canonicalUrl, "https://titanzero.io"+p);
  assert.match(meta.description, /cleaning/i);
  assert.doesNotMatch(meta.title+meta.description, /voice agents|credits|\$|unlimited|buy now/i);
  assert.equal(resolvePublicPluginMarketingSeo(p, "https://other.example"), null);
  assert.equal(isUnapprovedPluginMarketingPath(p),false);
  assert.equal(isUnapprovedPluginSitemapUrl(p,'https://titanzero.io'),false);
 }
 for (const p of prohibited) {
  for (const variant of [p,p+'/',p+'?x=1']) {
   assert.equal(isUnapprovedPluginMarketingPath(variant),true);
   assert.equal(isUnapprovedPluginSitemapUrl(variant,'https://titanzero.io'),true);
   assert.equal(isUnapprovedPluginSitemapUrl('https://titanzero.io'+variant,'https://titanzero.io'),true);
  }
 }
 assert.equal(isUnapprovedPluginMarketingPath('/privacy'),true,'unreviewed native policy not indexed');
 assert.equal(isUnapprovedPluginMarketingPath('/invoice-view/x/y'),false,'private invoice has a separate stronger boundary');
 assert.equal(isUnapprovedPluginSitemapUrl('https://other.example/plugins/terms','https://titanzero.io'),true,'unrelated external URL refused');
 const staticSitemap = read('client/public/sitemap.xml');
 const allStaticPaths = [...staticSitemap.matchAll(/<loc>https:\/\/titanzero\.io([^<]*)<\/loc>/g)].map(m=>m[1]);
 assert.deepEqual(allStaticPaths,PUBLIC_MARKETING_PATHS);
 assert.equal(HELD_CLEANING_MARKETING_PATHS.length,41);
 assert.equal(PUBLIC_CLEANING_MARKETING_PATHS.length,13);
 const app = read('client/src/App.tsx');
 for(const p of PUBLIC_MARKETING_PATHS.filter(p=>!p.startsWith('/blog/'))) assert.ok(app.includes('path="'+p+'"'),p);
 assert.deepEqual(PUBLIC_ARTICLE_MARKETING_PATHS,articles);
 assert.deepEqual([...read('client/src/lib/cleaningArticles.ts').matchAll(/slug: "([^"]+)"/g)].map(m=>'/blog/'+m[1]),articles);
 assert.equal(isIndexableMarketingPath('/blog/unknown'),false);
 assert.equal(normalizeMarketingSitemapUrl('https://evil.example/cleaning','https://evil.example'),null);
 assert.equal(normalizeMarketingSitemapUrl('/cleaning?','https://titanzero.io'),null);
 assert.equal(normalizeMarketingSitemapUrl('/app/../cleaning','https://titanzero.io'),null);
 const tools = read('client/src/pages/CleaningTools.tsx');
 assert.match(tools, /const \[location\] = useLocation\(\);/);
 assert.match(tools,/const unapprovedPath = isUnapprovedPluginMarketingPath\(location\)/);
 assert.match(tools,/noIndex=\{unapprovedPath\} noFollow=\{unapprovedPath\}/);
 assert.equal(isUnapprovedPluginMarketingPath('/cleaning/tools'),false,'tool hub stays indexable');
 for(const p of HELD_CLEANING_MARKETING_PATHS.filter(p=>p.startsWith('/cleaning/tools/')||p.startsWith('/cleaning/services/'))) assert.ok(tools.includes('"'+p.split('/').at(-1)+'"'),p);
 const pluginPaths = [...staticSitemap.matchAll(/<loc>https:\/\/titanzero\.io(\/plugins[^<]*)<\/loc>/g)].map(m=>m[1]);
 assert.deepEqual(pluginPaths,approved);
 const product = read('client/src/components/landing/ProductPage.tsx');
 assert.match(product,/const unapprovedPluginPage = isUnapprovedPluginMarketingPath\(path\)/);
 assert.match(product,/noIndex=\{unapprovedPluginPage\} noFollow=\{unapprovedPluginPage\}/);
});

// Mount the actual source middleware/route blocks in a real local Express app.
// Only storage and the HTML template's location are fixture inputs: no production DB or network.
test('mounted crawler and dynamic sitemap HTTP use the exact plugin allowlist without exposing bearer paths', async () => {
 const index = read('server/index.ts');
 const headers = index.slice(index.indexOf('const seoPublicPaths ='),index.indexOf('// Correlation ID middleware'));
 const seoStart = index.indexOf('const isPublicRoute =');
 const seoEnd = index.indexOf('  if (!isProduction) {',seoStart);
 assert.ok(seoStart > 0 && seoEnd > seoStart);
 const crawler = index.slice(seoStart,seoEnd)
  .replace('import.meta.dirname',JSON.stringify(path.join(root,'dist')))
  .replace("path.join(process.cwd(), 'client', 'index.html')",JSON.stringify(path.join(root,'client','index.html')));
 const routes = read('server/routes/public-routes.ts');
 const seoRoutes = routes.slice(routes.indexOf('const SEO_DEFAULT_URLS:'),routes.indexOf('  router.use(createPublicMarketingRoutes(ctx));'));
 assert.match(seoRoutes,/router.get\("\/sitemap.xml"/);
 let canonicalBaseUrl='https://titanzero.io', unavailable=false;
 const storage = { getSeoSettings:async()=>{if(unavailable)throw Error('fixture unavailable');return ({canonicalBaseUrl,defaultTitle:'Synthetic cleaning marketing',defaultDescription:'Synthetic factual scope',sitemapUrls:[...prohibited,`https://titanzero.io${prefix}/terms`,...approved.slice(0,1),'/other-public','/app/dashboard','/admin/dashboard','/invoice-view/company/'+fixtureToken,'/api/receipt','/blog/cleaning-tips','https://titanzero.io/cleaning/tools/','https://titanzero.io/cleaning?token='+fixtureToken, 'javascript:alert(1)','https://other.example/invoice-view/company/'+fixtureToken+'?secret='+fixtureToken,'https://other.example/cleaning','https://titanzero.io/cleaning#'+fixtureToken,'//other.example/cleaning']});},getGlobalSetting:async()=>null };
 const app=express(), logged=[];
 const logger={error:(...args)=>logged.push(args)};
 const headerCode=(await transform(headers+'\n'+crawler,{loader:'ts',format:'cjs',target:'node22'})).code;
 const routeCode=(await transform(seoRoutes,{loader:'ts',format:'cjs',target:'node22'})).code;
 vm.runInNewContext(headerCode,{app,PUBLIC_MARKETING_ORIGIN,PUBLIC_MARKETING_PATHS,isIndexableMarketingPath,isUnapprovedPluginMarketingPath,resolvePublicPluginMarketingSeo,isSensitiveInvoicePath,isPrivateInvoicePage,storage,logger,path,isProduction:false,process},{importModuleDynamically:vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER});
 // The crawler skips .xml/.txt paths, so these are the actual dynamic route responses.
 vm.runInNewContext(routeCode,{router:app,PUBLIC_MARKETING_ORIGIN,PUBLIC_MARKETING_PATHS,normalizeMarketingSitemapUrl,resolvePublicPluginMarketingSeo,storage,logger,process});
 app.use((_req,res)=>res.status(404).send('not served by marketing crawler'));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 const base=`http://127.0.0.1:${server.address().port}`;
 try {
  for (const p of [...approved,...PUBLIC_CLEANING_MARKETING_PATHS]) {
   const response=await fetch(base+p,{headers:{'User-Agent':'Googlebot','X-Forwarded-Proto':'https','X-Forwarded-Host':'titanzero.pro'}});
   assert.equal(response.status,200);assert.equal(response.headers.get('x-robots-tag'),'index, follow');
   const html=await response.text();assert.match(html,/name="robots" content="index, follow"/);
   assert.ok(html.includes(`<link rel="canonical" href="https://titanzero.io${p}" />`),p);
   assert.ok(html.includes(resolvePublicPluginMarketingSeo(p,"https://titanzero.io").description));
   assert.doesNotMatch(html,/AI-powered voice agents for automated calling|Synthetic factual scope/);
  }
  for (const p of prohibited) {
   const response=await fetch(base+p,{headers:{'User-Agent':'Googlebot','X-Forwarded-Proto':'https','X-Forwarded-Host':'titanzero.pro'}});
   assert.equal(response.status,200);assert.equal(response.headers.get('x-robots-tag'),'noindex, nofollow');
   const html=await response.text();assert.match(html,/name="robots" content="noindex, nofollow"/);assert.doesNotMatch(html,/rel="canonical"/);
  }
  const customHost=await fetch(base+prefix,{headers:{'User-Agent':'Googlebot','X-Forwarded-Proto':'https','X-Forwarded-Host':'other.example'}});
  const customHtml=await customHost.text();assert.match(customHtml,/Manage cleaning bookings/);assert.match(customHtml,/https:\/\/titanzero\.io\/plugins/);assert.doesNotMatch(customHtml,/other\.example/);
  unavailable=true;
  const withoutSettings=await fetch(base+prefix,{headers:{'User-Agent':'Googlebot','X-Forwarded-Proto':'https','X-Forwarded-Host':'titanzero.pro'}});
  assert.match(await withoutSettings.text(),/Manage cleaning bookings/);
  unavailable=false;
  const alias=await fetch(base+'/scheduling-enquiries-terms/?token='+fixtureToken,{redirect:'manual',headers:{'Host':'evil.example','X-Forwarded-Host':'evil.example'}});
  assert.equal(alias.status,308);assert.equal(alias.headers.get('location'),'https://titanzero.io'+prefix+'/terms');assert.equal(alias.headers.get('x-robots-tag'),'noindex, nofollow');
  unavailable=true;
  for(const p of ['/pricing','/blog/unknown','/other-public','/app/dashboard']){
   const r=await fetch(base+p+'?token='+fixtureToken,{headers:{'User-Agent':'Googlebot','X-Forwarded-Host':'evil.example'}});assert.equal(r.headers.get('x-robots-tag'),'noindex, nofollow');const h=await r.text();assert.match(h,/name="robots" content="noindex, nofollow"/);assert.doesNotMatch(h,/rel="canonical"|SYNTHETIC_PRIVATE_INVOICE_PATH_ONLY|evil\.example/);
  }
  unavailable=false;
  const privateResponse=await fetch(`${base}/invoice-view/company/${fixtureToken}`,{headers:{'User-Agent':'Googlebot'}});
  assert.equal(privateResponse.status,404,'crawler must not handle the separate private invoice');
  assert.equal(privateResponse.headers.get('x-robots-tag'),'noindex, nofollow');assert.equal(privateResponse.headers.get('referrer-policy'),'no-referrer');assert.doesNotMatch(await privateResponse.text(),new RegExp(fixtureToken));
  const sitemap=await fetch(base+'/sitemap.xml');assert.equal(sitemap.status,200);
  const xml=await sitemap.text();const locs=[...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m=>m[1]);
  const pluginLocs=locs.filter(url=>new URL(url).pathname.startsWith('/plugins'));
  assert.deepEqual(pluginLocs,approved.map(p=>'https://titanzero.io'+p));
  assert.ok(!locs.includes('https://titanzero.io/other-public'),'unknown same-site URL withheld');
  assert.deepEqual(locs, PUBLIC_MARKETING_PATHS.map(p=>'https://titanzero.io'+p));
  for(const p of prohibited) assert.ok(!locs.includes('https://titanzero.io'+p));
  assert.ok(!locs.some(url=>/\/(?:app|admin|api)\//.test(url)));
  assert.doesNotMatch(xml,/other\.example|SYNTHETIC_PRIVATE_INVOICE_PATH_ONLY/);
  assert.equal(locs.some(url=>url.includes('/%70lugins/')),false);
  assert.equal(locs.some(url=>url.includes('/invoice-view/')),false);
  canonicalBaseUrl='https://titanzero.pro';
  const firstParty=await fetch(base+'/sitemap.xml',{headers:{'X-Forwarded-Host':'titanzero.pro','X-Forwarded-Proto':'https'}});
  const firstPartyLocs=[...(await firstParty.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(m=>m[1]).filter(url=>new URL(url).pathname.startsWith('/plugins'));
  assert.deepEqual(firstPartyLocs,approved.map(p=>'https://titanzero.io'+p));
  canonicalBaseUrl='https://evil.example';
  const hostile=await fetch(base+'/sitemap.xml',{headers:{'Host':'evil.example','X-Forwarded-Host':'evil.example','X-Forwarded-Proto':'http'}});
  assert.doesNotMatch(await hostile.text(),/evil\.example|SYNTHETIC_PRIVATE_INVOICE_PATH_ONLY/);
  const robots=await fetch(base+'/robots.txt');const rules=await robots.text();
  for(const p of PUBLIC_MARKETING_PATHS) assert.ok(rules.includes(`Allow: ${p}\n`));
  assert.ok(!rules.includes(`Allow: ${prefix}/terms\n`));assert.doesNotMatch(rules,/evil\.example/);assert.match(rules,/Sitemap: https:\/\/titanzero\.io\/sitemap.xml/);
  assert.equal(logged.length,0);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
