import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../../client/src/hooks/useWorkspaceNavigation.ts',import.meta.url),'utf8');
const start=source.indexOf('function verifiedCompanyList('), end=source.indexOf('const icons =',start);
const qStart=source.indexOf('queryFn: async'),qEnd=source.indexOf('enabled: native',qStart);
const rStart=source.indexOf('let role: WorkspaceRole'),rEnd=source.indexOf('const features =',rStart);
assert.ok(start>=0&&end>start&&qStart>=0&&qEnd>qStart&&rStart>=0&&rEnd>rStart);
const parser=source.slice(start,end),query=source.slice(qStart,qEnd),render=source.slice(rStart,rEnd);
const company='fixture-company',actor='fixture-actor',header='fixture-header';
const valid=role=>({activeCompanyId:company,companies:[{id:company,role}]});
const env=(payload,observer,authHeader=header)=>({observer,AuthStorage:{getAuthHeader:()=>authHeader,isSessionTimedOut:()=>false},TeamAuth:{isAuthenticated:()=>false},native:true,withAuthDeadline:async fn=>fn(new AbortController().signal),apiRequest:async()=>({json:async()=>payload}),workspaceActorId:(h,c)=>{if(h!==header||c!==company)throw Error('scope changed');return actor;},workspaceRole:v=>['owner','admin','member'].includes(v)?v:null});
async function queryBody(payload,observer){return runInNewContext(stripTypeScriptTypes(parser+`\n({${query}}).queryFn({signal:undefined})`),env(payload,observer));}
function renderBody(payload,observer,authHeader=header){return runInNewContext(stripTypeScriptTypes(parser+`\n${render}\n({role,companyId,actorId})`),{...env(payload,observer,authHeader),companies:{data:payload,isSuccess:true,isFetchedAfterMount:true,isFetching:false}});}
const invalid=[null,{},[],{activeCompanyId:company,companies:null},{activeCompanyId:company,companies:{}},{activeCompanyId:42,companies:[]},{activeCompanyId:company,companies:[null]},{activeCompanyId:company,companies:[{id:company,role:1}]},{activeCompanyId:company,companies:[{id:company,role:'member'},{id:company,role:'owner'}]},{activeCompanyId:company,companies:[{id:'other',role:'owner'}]},{...valid('owner'),dashboardActorId:1}];
for(const observer of [undefined,'dashboard']){
 test(`${observer??'sidebar'} rejects malformed API success and neutralizes malformed shared data`,async()=>{for(const payload of invalid){await assert.rejects(queryBody(payload,observer),/Company membership unavailable/);const actual=renderBody(payload,observer);assert.equal(actual.role,null);assert.equal(actual.companyId,'');assert.equal(actual.actorId,'');}});
 test(`${observer??'sidebar'} preserves verified owner/admin/member and companyless neutral behavior`,async()=>{for(const role of ['owner','admin','member']){const result=await queryBody(valid(role),observer);const actual=renderBody(result,observer);assert.equal(actual.role,role);assert.equal(actual.companyId,company);assert.equal(actual.actorId,actor);}const result=await queryBody({activeCompanyId:null,companies:[]},observer);assert.equal(renderBody(result,observer).role,null);});
}
test('dashboard actor proof and current scope mismatch remain fail-closed',async()=>{const result=await queryBody(valid('owner'),'dashboard');assert.equal(renderBody({...result,dashboardActorId:'other'},'dashboard').role,null);assert.equal(renderBody(result,'dashboard','changed-header').role,null);assert.equal(renderBody(valid('owner'),undefined,'changed-header').role,null);});
