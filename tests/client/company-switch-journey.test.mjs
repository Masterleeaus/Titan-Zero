import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { workspaceIdentity } from '../../client/src/lib/workspace-company-request.ts';

const source=readFileSync(new URL('../../client/src/components/CompanySwitcher.tsx',import.meta.url),'utf8');
const start=source.indexOf('  const switchTo ='),end=source.indexOf('  return (',start);
assert.ok(start>=0&&end>start);
const handler=stripTypeScriptTypes(source.slice(start,end))+'\nswitchTo';
const company='11111111-1111-1111-1111-111111111111',target='22222222-2222-2222-2222-222222222222',other='33333333-3333-3333-3333-333333333333';
const actor='fixture-actor',jwt=(c,a=actor)=>'header.'+Buffer.from(JSON.stringify({companyId:c,userId:a})).toString('base64url')+'.fixture';
const old=jwt(company),next=jwt(target),valid={token:next,expiresIn:900,companyId:target};
async function scenario({initialTeam=null,initialToken=old,dataActive=company,companyId=target,preflightChange=false,change=null,body=valid,httpOk=true,throwRequest=false,tokenOk=true,expiryOk=true,partial=false,teamOnWrite=false,changeOnPurge=false,purgeRejects=false,closeMenu=false,double=false,unconfirmed=false}={}){
 let current=initialToken,team=initialTeam,removals=0,queryClears=0,purges=0,reloads=0;
 const loading=[],requests=[],writes=[],expiries=[],toasts=[];
 const header=()=>team?'Bearer '+team:current?'Bearer '+current:null;
 const ctx={companySwitchInFlight:false,switching:null,mounted:{current:true},confirmed:{current:unconfirmed?null:{header:header(),epoch:0}},epoch:0,
 data:{activeCompanyId:dataActive,companies:[{id:company},{id:target}]},uuid:/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
 setSwitching:v=>loading.push(v),AuthStorage:{getToken:()=>current,getTeamToken:()=>team,getAuthHeader:header,isSessionTimedOut:()=>false,setToken(v){writes.push(v);if(tokenOk||partial)current=v;if(teamOnWrite)team='new-team';return tokenOk;},setTokenExpiry(v){expiries.push(v);return expiryOk;},removeToken(){removals++;current=null;return true;}},
 workspaceIdentity,toast:v=>toasts.push(v),t:(k,o)=>o?.defaultValue??k,ensureValidToken:async()=>{if(preflightChange)current='new-native';return true;},
 withAuthDeadline:fn=>fn(new AbortController().signal),fetch:async(url,opts)=>{requests.push({url,headers:opts.headers,body:JSON.parse(opts.body),credentials:opts.credentials,redirect:opts.redirect});if(throwRequest)throw Error('fixture');return {ok:httpOk,json:async()=>{if(change==='native')current='new-native';if(change==='team')team='new-team';if(change==='logout')current=null;if(closeMenu)ctx.mounted.current=false;return body;}};},
 queryClient:{clear(){queryClears++;}},purgePwaCaches:async()=>{purges++;if(changeOnPurge)current='newer-native';if(purgeRejects)throw Error('synthetic cache deadline');},window:{location:{reload:()=>reloads++}},apiRequest:async(_method,url,body)=>{requests.push({url,body});return{json:async()=>valid};}};
 const fn=runInNewContext(handler,ctx),pending=fn(companyId);if(double)await fn(companyId);await pending;
 assert.equal(ctx.companySwitchInFlight,false);
 return {current,team,removals,queryClears,purges,reloads,loading,requests,writes,expiries,toasts};
}
test('one intentional company switch pins original bearer, including menu closure',async()=>{
 for(const options of [{double:true},{closeMenu:true}]){
 const r=await scenario(options);assert.equal(r.requests.length,1);assert.equal(r.requests[0].headers.Authorization,'Bearer '+old);assert.deepEqual(r.requests[0].body,{companyId:target});assert.equal(r.requests[0].credentials,'same-origin');assert.equal(r.requests[0].redirect,'error');assert.deepEqual(r.writes,[next]);assert.deepEqual(r.expiries,[900]);assert.equal(r.queryClears,1);assert.equal(r.purges,1);assert.equal(r.reloads,1);assert.deepEqual(r.loading,options.closeMenu?[target]:[target,null]);}
});
test('unverified or stale selections, preflight refresh and team session cannot send mutation',async()=>{
 for(const options of [{initialTeam:'team'},{initialToken:null},{dataActive:other},{companyId:other},{preflightChange:true},{unconfirmed:true}]){
 const r=await scenario(options);assert.equal(r.requests.length,0);assert.equal(r.writes.length,0);assert.equal(r.reloads,0);}
});
test('stale reply cannot replace newer native/team or logout state',async()=>{
 for(const change of ['native','team','logout']){const r=await scenario({change});assert.equal(r.requests.length,1);assert.equal(r.writes.length,0);assert.equal(r.reloads,0);}
});
test('malformed success or wrong response identity never persists or reloads',async()=>{
 for(const body of [null,{}, {...valid,companyId:other},{...valid,token:jwt(other)},{...valid,token:jwt(target,'other-actor')},{...valid,expiresIn:0},{...valid,success:false}]){
 const r=await scenario({body});assert.equal(r.requests.length,1);assert.equal(r.writes.length,0);assert.equal(r.reloads,0);}
});
test('partial candidate token cleanup leaves a separate team session untouched',async()=>{
 const failed=await scenario({tokenOk:false});assert.equal(failed.current,old);assert.equal(failed.removals,0);assert.equal(failed.reloads,0);
 for(const options of [{tokenOk:false,partial:true},{expiryOk:false},{expiryOk:false,teamOnWrite:true},{teamOnWrite:true}]){
 const r=await scenario(options);assert.equal(r.current,null);assert.equal(r.removals,1);assert.equal(r.reloads,0);assert.equal(r.team,options.teamOnWrite?'new-team':null);}
});
test('uncertain response is not automatically retried and changed post-purge session stays in place',async()=>{
 for(const options of [{throwRequest:true},{httpOk:false}]){const r=await scenario(options);assert.equal(r.requests.length,1);assert.equal(r.writes.length,0);assert.equal(r.reloads,0);}
 const changed=await scenario({changeOnPurge:true});assert.equal(changed.current,'newer-native');assert.equal(changed.reloads,0);assert.equal(changed.writes.length,1);
 const bounded=await scenario({purgeRejects:true});assert.equal(bounded.purges,1);assert.equal(bounded.reloads,1);
});
test('menu and actor-keyed company discovery are tied to fresh native header and deadline',()=>{
 assert.match(source,/let companySwitchInFlight = false/);
 assert.match(source,/onSelect=\{event => \{ event.preventDefault\(\); void switchTo\(company.id\); \}\}/);
 assert.match(source,/if \(mounted.current\) setSwitching\(null\)/);
 assert.match(source,/queryKey: \["company-switcher", identity\?\.companyId \?\? null, identity\?\.actorId \?\? null, epoch\]/);
 assert.match(source,/nativeHeader\(\) !== captured \|\| observed.current !== captured \|\| signal.aborted/);
 assert.match(source,/credentials: "omit", cache: "no-store", signal: requestSignal/);
});

test('list query cannot fetch or cache another actor under old render identity',async()=>{
 const from=source.indexOf('    queryFn: async ({ signal }) => {');
 const to=source.indexOf('\n    },\n  });',from);
 const fnSource=stripTypeScriptTypes(source.slice(from,to+6).replace('queryFn:','').trim())+'';
 const listFrom=source.indexOf('function companyList('),listTo=source.indexOf('export function CompanySwitcher()',listFrom);
 const listSource=stripTypeScriptTypes(source.slice(listFrom,listTo));
 const different=jwt(company,'different');
 for(const variant of ['preflight-change','reply-change','same']){
   let current=old,requests=0;
   const confirmed={current:null},observed={current:'Bearer '+old};
   const ctx={identity:{companyId:company,actorId:actor},nativeHeader:()=>current?'Bearer '+current:null,confirmed,observed,epoch:0,workspaceIdentity,uuid:/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
   ensureValidToken:async()=>{if(variant==='preflight-change'){current=different;observed.current='Bearer '+different;}return true;},
   withAuthDeadline:fn=>fn(new AbortController().signal),
   fetch:async(_url,opts)=>{requests++;assert.equal(opts.headers.Authorization,'Bearer '+old);return{ok:true,json:async()=>{if(variant==='reply-change'){current=different;observed.current='Bearer '+different;}return{activeCompanyId:company,companies:[{id:company,name:'Fixture'},{id:target,name:null}]};}};}};
   const fn=runInNewContext(listSource+'\n('+fnSource+')',ctx);
   if(variant==='same'){const result=await fn({signal:new AbortController().signal});assert.equal(result.activeCompanyId,company);assert.equal(confirmed.current.header,'Bearer '+old);assert.equal(requests,1);}
   else{await assert.rejects(()=>fn({signal:new AbortController().signal}));assert.equal(requests,variant==='preflight-change'?0:1);assert.equal(confirmed.current,null);}
 }
});
test('server switch token response explicitly avoids caching',()=>{
 const server=readFileSync(new URL('../../server/routes/auth-company-routes.ts',import.meta.url),'utf8');
 const start=server.indexOf('router.post("/api/auth/switch-company"');
 assert.ok(start>=0);
 assert.match(server.slice(start,start+250),/res\.setHeader\("Cache-Control", "private, no-store"\)/);
});
