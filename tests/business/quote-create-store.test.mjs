import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCatalogueQuote,quoteAmounts} from '../../server/modules/business/quote-create-store.mjs';
const company='00000000-0000-4000-8000-000000000001';
const client='00000000-0000-4000-8000-000000000002';
const service='00000000-0000-4000-8000-000000000003';
const property='00000000-0000-4000-8000-000000000004';
const quote='00000000-0000-4000-8000-000000000005';
const input={clientId:client,serviceId:service,durationMinutes:90,taxRateBps:1000,creationKey:'quote-1'};
const active={id:service,companyId:company,name:'Cleaning',pricingMode:'hourly',rateCents:101,currency:'AUD',active:true,version:3};
function db(responses){const calls=[];return {calls,async query(sql,args){calls.push({sql,args});if(!responses.length)throw Error('Unexpected query');return {rows:responses.shift()};}};}
test('minor-unit rounding and integer bounds',()=>{
 assert.deepEqual(quoteAmounts(152,1000),{subtotalCents:152,taxCents:15,totalCents:167});
 assert.deepEqual(quoteAmounts(5,1000),{subtotalCents:5,taxCents:1,totalCents:6});
 assert.throws(()=>quoteAmounts(2147483647,1),/range/);
 assert.throws(()=>quoteAmounts(100,-1),/tax/);
});
test('new quote uses locked catalogue and server-calculated totals',async()=>{
 const c=db([[],[],[{id:client,transactionTime:new Date()}],[active],[{id:quote}]]);
 assert.deepEqual(await createCatalogueQuote(c,company,input),{created:true,quote:{id:quote}});
 assert.match(c.calls[0].sql,/pg_advisory_xact_lock/);
 assert.match(c.calls[3].sql,/active FOR SHARE/);
 assert.deepEqual(c.calls[4].args,[company,client,null,service,3,'Cleaning','hourly',101,90,1000,'quote-1','AUD',152,15,167,null,null]);
});
test('identical replay returns historical quote before reading catalogue',async()=>{
 const old={id:quote,...input,propertyId:null,notes:null,expiresAt:null,subtotalCents:152};
 const c=db([[],[old]]);
 assert.deepEqual(await createCatalogueQuote(c,company,input),{created:false,quote:old});
 assert.equal(c.calls.length,2);
});
test('changed replay conflicts and does not insert',async()=>{
 const c=db([[],[{...input,propertyId:null,notes:null,expiresAt:null,durationMinutes:60}]]);
 await assert.rejects(createCatalogueQuote(c,company,input),/creation key conflict/);
 assert.equal(c.calls.length,2);
});
test('unknown customer, property, and inactive service fail closed',async()=>{
 assert.equal(await createCatalogueQuote(db([[],[],[]]),company,input),null);
 const c=db([[],[],[{id:client,transactionTime:new Date()}],[]]);
 assert.equal(await createCatalogueQuote(c,company,{...input,propertyId:property}),null);
 assert.deepEqual(c.calls[3].args,[company,client,property]);
 assert.equal(await createCatalogueQuote(db([[],[],[{id:client,transactionTime:new Date()}],[]]),company,input),null);
});
test('rejects foreign catalogue snapshot and expired quote',async()=>{
 const customer={id:client,transactionTime:new Date('2026-12-14T08:00:00Z')};
 await assert.rejects(createCatalogueQuote(db([[],[],[customer],[{...active,companyId:property}]]),company,input),/Service unavailable/);
 await assert.rejects(createCatalogueQuote(db([[],[],[customer]]),company,{...input,expiresAt:new Date('2026-12-13T08:00:00Z')}),/expired/);
});
test('rejects client price or currency overrides and missing tax decision',async()=>{
 for(const bad of [{...input,rateCents:1},{...input,currency:'USD'},{...input,taxRateBps:undefined},{...input,durationMinutes:4}]){
  const c=db([]);await assert.rejects(createCatalogueQuote(c,company,bad),/Invalid quote request/);assert.equal(c.calls.length,0);
 }
});


test('new single-service quotes reject missing or malformed versioned catalogue evidence before insert',async()=>{
 const customer={id:client,transactionTime:new Date()};
 for(const patch of [{version:null},{version:undefined},{version:0},{version:-1},{version:1.5},{version:2147483648},{version:'3'},{name:null},{name:undefined},{name:'   '},{name:42}]){
  const c=db([[],[],[customer],[{...active,...patch}]]);
  await assert.rejects(createCatalogueQuote(c,company,input),/verified totals and currency/);
  assert.equal(c.calls.length,4);
  assert.equal(c.calls.some(x=>/INSERT INTO estimates/.test(x.sql)),false);
 }
});
test('historical quote replay does not require the current service version or name',async()=>{
 const old={id:quote,...input,propertyId:null,notes:null,expiresAt:null,subtotalCents:152,serviceVersion:1,serviceName:'Historical cleaning'};
 const c=db([[],[old]]);
 assert.deepEqual(await createCatalogueQuote(c,company,input),{created:false,quote:old});
 assert.equal(c.calls.length,2);
});

test('a new quote refuses non-convertible catalogue labels without changing old replays',async()=>{
 const customer={id:client,transactionTime:new Date()};
 for(const name of ['Bad\nlabel','Bad\x7flabel','x'.repeat(201)]){
  const c=db([[],[],[customer],[{...active,name}],[{id:quote}]]);
  await assert.rejects(createCatalogueQuote(c,company,input),/verified totals and currency/);
  assert.equal(c.calls.length,4);
  const old={id:quote,...input,propertyId:null,notes:null,expiresAt:null,serviceVersion:1,serviceName:name};
  const replay=db([[],[old]]);
  assert.deepEqual(await createCatalogueQuote(replay,company,input),{created:false,quote:old});
  assert.equal(replay.calls.length,2);
 }
});

test('canonical desk same-key reconciliation can return current approved linked quote, not an original creation receipt',async()=>{
 const current={id:quote,...input,propertyId:null,notes:null,expiresAt:null,status:'approved',sentAt:new Date('2027-02-01T00:00:00Z'),workOrderId:'00000000-0000-4000-8000-000000000006',subtotalCents:152};
 const c=db([[],[current]]);
 assert.deepEqual(await createCatalogueQuote(c,company,input),{created:false,quote:current});
 assert.equal(c.calls.length,2);assert.ok(c.calls.every(x=>x.sql.startsWith('SELECT')));
});
