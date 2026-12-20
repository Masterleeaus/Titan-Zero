import test from 'node:test';
import assert from 'node:assert/strict';
import { validateService, listServices, findActiveService, createService, replaceService } from '../../server/modules/business/service-catalogue.mjs';
const A='11111111-1111-4111-8111-111111111111', S='22222222-2222-4222-8222-222222222222';
const input=()=>({name:' Clean ',pricingMode:'fixed',rateCents:8500,currency:'AUD',durationMinutes:60});
test('strict input validation and defaults',()=>{
 assert.deepEqual(validateService(input()),{...input(),name:'Clean',description:null,active:true});
 for(const patch of [{name:' '},{companyId:A},{rateCents:-1},{rateCents:1.5},{rateCents:100000001},{currency:'aud'},{durationMinutes:481},{active:'false'},{pricingMode:'custom'}])
  assert.throws(()=>validateService({...input(),...patch}));
});
test('query methods bind company, service, values and version',async()=>{
 const calls=[]; const client={query:async(sql,args)=>{calls.push({sql,args});return {rows:[{id:S}]}}};
 await listServices(client,A); await findActiveService(client,A,S); await createService(client,A,input()); await replaceService(client,A,S,1,{...input(),active:false});
 assert.deepEqual(calls.map(c=>c.args[0]),[A,A,A,A]);
 assert.match(calls[0].sql,/company_id=\$1/); assert.match(calls[1].sql,/id=\$2 AND active/);
 assert.deepEqual(calls[2].args,[A,'Clean',null,'fixed',8500,'AUD',60,true]);
 assert.deepEqual(calls[3].args,[A,S,1,'Clean',null,'fixed',8500,'AUD',60,false]);
 assert.match(calls[3].sql,/version=\$3/); assert.match(calls[3].sql,/version=version\+1/);
});
test('missing and stale services return null; invalid tenant never queries',async()=>{
 const client={query:async()=>({rows:[]})};
 assert.equal(await findActiveService(client,A,S),null);
 assert.equal(await replaceService(client,A,S,1,input()),null);
 await assert.rejects(listServices({query:()=>assert.fail('query called')},'bad'),/Invalid identifier/);
});

test('catalogue only accepts plain-text names that can convert from quote to job',()=>{
 assert.equal(validateService({...input(),name:'é'.repeat(200)}).name.length,200);
 for(const name of ['Bad\nlabel','\tCleaning','Bad\x7flabel','x'.repeat(201)]) {
  assert.throws(()=>validateService({...input(),name}),/Invalid service fields/);
 }
});
