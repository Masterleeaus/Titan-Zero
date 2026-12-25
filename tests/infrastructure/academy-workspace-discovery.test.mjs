import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifiedAcademyScope } from '../../client/src/lib/academy-scope.ts';

const company='11111111-1111-1111-1111-111111111111';
const other='22222222-2222-2222-2222-222222222222';
const actor='fixture-user';
const jwt=(c=company,a=actor,signature='synthetic')=>'Bearer eyJhbGciOiJIUzI1NiJ9.'+Buffer.from(JSON.stringify({companyId:c,userId:a})).toString('base64url')+'.'+signature;
const token=jwt();
const body=role=>({activeCompanyId:company,companies:[{id:company,name:'Fixture',role}]});
test('confirmed native owner/admin/member own active workspace is recognized',()=>{
  for(const role of ['owner','admin','member']) assert.deepEqual(verifiedAcademyScope(body(role),token,token),{companyId:company,actorId:actor,role});
});
test('missing, stale, foreign, malformed, or duplicate membership cannot authorize a scope',()=>{
  for(const response of [null,[],{}, {activeCompanyId:other,companies:body('owner').companies},{activeCompanyId:company,companies:[]},{activeCompanyId:company,companies:[{id:other,role:'owner'}]},{activeCompanyId:company,companies:[...body('owner').companies,...body('member').companies]},body(null),body('unknown'),body('manager')]) assert.equal(verifiedAcademyScope(response,token,token),null);
  for(const bearer of [null,'not a token',jwt(other),jwt(company,'invalid actor'),jwt('not-a-company')]) assert.equal(verifiedAcademyScope(body('owner'),bearer,bearer),null);
});
test('original bearer must be identical, including post-discovery same-scope refresh',()=>{
  for(const changed of [null,jwt(other),jwt(company,'other-user'),jwt(company,actor,'newSignature')]) assert.equal(verifiedAcademyScope(body('owner'),token,changed),null);
});
test('mounted discovery uses verified membership response and captured exact authorization',()=>{
  const page=readFileSync(new URL('../../client/src/pages/AcademyPage.tsx',import.meta.url),'utf8');
  const route=readFileSync(new URL('../../server/routes/auth-company-routes.ts',import.meta.url),'utf8');
  assert.match(route,/router\.get\("\/api\/auth\/companies", authenticateToken/);
  assert.match(route,/activeCompanyId: normaliseCompanyId\(req\.user\?\.companyId\)/);
  assert.match(route,/role: roles\.get\(id\) \?\? null/);
  assert.doesNotMatch(page,/queryKey: \["\/api\/auth\/me"\]/);
  assert.match(page,/queryKey: \["\/api\/auth\/companies", "academy-scope", identity\?\.companyId\?\?null, identity\?\.actorId\?\?null, epoch\]/);
  assert.match(page,/headers: \{ Authorization: captured \}, credentials: "omit", cache: "no-store", signal: requestSignal/);
  assert.match(page,/verifiedAcademyScope\(body, captured, currentNativeHeader\(\)\)/);
  assert.match(page,/AuthStorage\.isTeamMember\(\) \|\| AuthStorage\.isSessionTimedOut\(\)/);
  assert.match(page,/confirmed\.current\?\.header === currentNativeHeader\(\)/);
  assert.match(page,/auth\.isFetchedAfterMount/);
  assert.match(page,/withAuthDeadline\(async requestSignal => \{/);
  assert.match(page,/\}, undefined, signal\)/);
});
