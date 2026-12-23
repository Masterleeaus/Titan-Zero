// Disposable real tenant/role/plan data + mounted production phone/address routes.
// All Twilio operations are synthetic; no live provider or phone purchase.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {register} from 'tsx/esm/api';
register();
const URL_=process.env.PAYMENT_PG_INTEGRATION_URL;
const skip=process.env.PAYMENT_PG_DISPOSABLE==='true'&&URL_?false:'requires disposable payment PG';
test('native commercial phone gate denies plugin/free/foreign/lapsed/legacy team before provider, scopes addresses and rechecks before purchase',{skip},async t=>{
 process.env.DATABASE_URL=URL_;process.env.JWT_SECRET='synthetic-only-voice-gate';process.env.NODE_ENV='test';
 const realFetch=globalThis.fetch;globalThis.fetch=(input,...args)=>{const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);if(url.hostname!=='127.0.0.1')throw Error('No outbound network allowed in synthetic voice test');return realFetch(input,...args);};
 t.after(()=>{globalThis.fetch=realFetch;});
 const [{default:express},{default:jwt},pg]=await Promise.all([import('express'),import('jsonwebtoken'),import('pg')]);
 const {pool,db}=await import('../../server/db.ts'),{storage}=await import('../../server/storage.ts');
 const {authenticateToken,checkActiveMembership}=await import('../../server/middleware/auth.ts');
 const {authenticateHybrid}=await import('../../server/middleware/hybrid-auth.ts');
 const {productionCommercialVoiceAccess}=await import('../../server/workforce/runtime/commercial-voice-access.ts');
 const {createPhoneRoutes}=await import('../../server/routes/phone-routes.ts');
 const {createUserAddressRoutes}=await import('../../server/routes/user-address-routes.ts');
 const {registerVoiceRoutes}=await import('../../server/routes/agent/voices.ts');
 const c=new pg.default.Client({connectionString:URL_});await c.connect();
 const co=randomUUID(),foreign=randomUUID(),owner=randomUUID(),admin=randomUUID(),member=randomUUID(),other=randomUUID(),r=randomUUID().slice(0,8);
 let http;t.after(async()=>{http?.closeAllConnections();http?.close();await c.end();await pool.end();});
 const meta=(origin,funding)=>({titan_zero_commercial:{catalogue_version:'2026-12-19',tier:'assistant',funding,origin,currency:'AUD'}});
 await c.query("INSERT INTO companies(id,name) VALUES($1,'Voice A'),($2,'Voice B')",[co,foreign]);
 for(const [u,role] of [[owner,'owner'],[admin,'admin'],[member,'member'],[other,'owner']]){
  await c.query("INSERT INTO users(id,email,password,name,credits) VALUES($1,$2,'x','Synthetic',1000)",[u,u+'@example.test']);
  await c.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES($1,$2,$3)",[u,u===other?foreign:co,role]);
 }
 const plans={};
 for(const [label,origin,funding,price] of [['nativeManaged','native','managed',99],['nativeByok','native','byok',79],['pluginByok','plugin','byok',79],['pluginManaged','plugin','managed',99],['legacy',null,null,99]]){
  const name=label+'_'+r;plans[label]=(await c.query("INSERT INTO plans(name,display_name,description,monthly_price,is_active,can_purchase_numbers,max_phone_numbers,features) VALUES($1,$1,'Synthetic',$2,true,true,5,$3) RETURNING id",[name,price,origin?meta(origin,funding):null])).rows[0].id;
 }
 const sub=(await c.query("INSERT INTO user_subscriptions(user_id,company_id,plan_id,status,current_period_start,current_period_end) VALUES($1,$2,$3,'active',now()-interval '1 day',now()+interval '30 days') RETURNING id",[owner,co,plans.nativeManaged])).rows[0].id;
 const set=async(label)=>c.query("UPDATE user_subscriptions SET plan_id=$2,status='active',current_period_end=now()+interval '30 days' WHERE id=$1",[sub,plans[label]]);
 const calls=[];let onRequirements,onBuy,onAddressCreate,onListAddresses,onGetAddress,bundleRequired=false;
 const twilioService={
  async searchAvailableNumbers(){calls.push('search');return [{phoneNumber:'+61000000000'}];},
  async getCountryRequirements(){calls.push('requirements');if(onRequirements)await onRequirements();return {addressRequired:'none',bundleRequired};},
  async listAddresses(){calls.push('listAddresses');if(onListAddresses)await onListAddresses();return [{sid:'ADown',customerName:'Synthetic own'},{sid:'ADforeign',customerName:'Synthetic foreign'}];},
  async createAddress(){calls.push('createAddress');if(onAddressCreate)await onAddressCreate();return {sid:'ADnew',verified:true,validated:true};},
  async getAddress(){calls.push('getAddress');if(onGetAddress)await onGetAddress();return {sid:'ADnew',verified:true,validated:true};},
  async deleteAddress(){calls.push('deleteAddress');return true;},
  async buyPhoneNumber(args){if(!onBuy){calls.push('BUY_MUST_NOT_RUN');throw Error('synthetic purchase forbidden');}calls.push('syntheticBuy');await onBuy(args);return {sid:'PNsynthetic',phoneNumber:args.phoneNumber,friendlyName:'Synthetic',capabilities:{voice:true}};},
  async releasePhoneNumber(){calls.push('syntheticRelease');return true;},
  async getPhoneNumberPricing(){calls.push('syntheticPricing');return {purchasePrice:'1.00',monthlyPrice:'1.00',priceUnit:'AUD'};},
 };
 const access=productionCommercialVoiceAccess;
 const app=express();app.use(express.json());
 const ctx={db,storage,authenticateToken,authenticateHybrid,checkActiveMembership,requireRole:()=>((_q,_s,next)=>next()),twilioService};
 app.use(createPhoneRoutes(ctx,access));app.use(createUserAddressRoutes(ctx,access));
 const voiceRouter=express.Router();registerVoiceRoutes(voiceRouter,ctx);app.use(voiceRouter);
 // Directly test legacy borrowed parent actor denial at same gate, no provider.
 const {commercialVoiceGate}=await import('../../server/workforce/runtime/commercial-voice-access.ts');
 app.get('/test-borrowed', (req,_res,next)=>{req.userId=owner;req.user={id:owner,companyId:co};req.isTeamMember=true;next();},commercialVoiceGate(access),(_q,res)=>{calls.push('BORROWED_MUST_NOT_RUN');res.sendStatus(200);});
 http=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 const base='http://127.0.0.1:'+http.address().port;
 const token=(actor=owner,company=co)=>jwt.sign({userId:actor,role:'user',companyId:company},process.env.JWT_SECRET,{expiresIn:'5m'});
 const request=(path,actor=owner,company=co,body)=>fetch(base+path,{method:body===undefined?'GET':'POST',headers:{authorization:'Bearer '+token(actor,company),'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const address={customerName:'Synthetic',street:'Synthetic',city:'Synthetic',region:'VIC',postalCode:'0000',isoCountry:'AU'};
 await c.query("INSERT INTO user_addresses(user_id,company_id,customer_name,street,city,region,postal_code,iso_country,twilio_address_sid,status) VALUES($1,$2,'Synthetic','Synthetic','Synthetic','VIC','0000','AU','ADown','verified'),($1,$3,'Synthetic','Synthetic','Synthetic','VIC','0000','AU','ADforeign','verified')",[owner,co,foreign]);
 for(const label of ['pluginByok','pluginManaged','legacy']){
  await set(label);const before=calls.length;
  for(const [path,body] of [['/api/phone-numbers/search?country=AU',undefined],['/api/phone-numbers/search/03',undefined],['/api/twilio/addresses',undefined],['/api/twilio/address-requirements/AU',undefined],['/api/phone-numbers/buy',{phoneNumber:'+61000000000',country:'AU'}],['/api/user/addresses',address],['/api/user/addresses/missing/refresh',undefined]])assert.equal((await request(path,owner,co,body)).status,403,label+path);
  assert.equal(calls.length,before);
 }
 await set('nativeManaged');
 await c.query("UPDATE user_subscriptions SET status='cancelled' WHERE id=$1",[sub]);
 assert.equal((await request('/api/phone-numbers/search?country=AU')).status,403,'Free/no current subscription');
 await set('nativeManaged');
 await c.query("INSERT INTO user_company_memberships(user_id,company_id,role) VALUES($1,$2,'owner')",[other,co]);
 const duplicate=(await c.query("INSERT INTO user_subscriptions(user_id,company_id,plan_id,status,current_period_start,current_period_end) VALUES($1,$2,$3,'active',now()-interval '1 day',now()+interval '30 days') RETURNING id",[other,co,plans.nativeManaged])).rows[0].id;
 assert.equal((await request('/api/phone-numbers/search?country=AU')).status,403,'ambiguous two paid grants');
 await c.query("DELETE FROM user_subscriptions WHERE id=$1",[duplicate]);await c.query("DELETE FROM user_company_memberships WHERE user_id=$1 AND company_id=$2",[other,co]);
 assert.equal((await request('/api/phone-numbers/search?country=AU',owner,foreign)).status,403);
 assert.equal((await request('/api/phone-numbers/search?country=AU',member)).status,403);
 assert.equal((await fetch(base+'/test-borrowed')).status,403);
 assert.equal(calls.length,0);
 assert.equal((await request('/api/phone-numbers/search?country=AU')).status,200);
 assert.equal((await request('/api/phone-numbers/search?country=AU',admin)).status,200);
 await set('nativeByok');assert.equal((await request('/api/twilio/address-requirements/AU')).status,200);
 const addresses=await request('/api/twilio/addresses');assert.equal(addresses.status,200);assert.deepEqual(await addresses.json(),[{sid:'ADown',customerName:'Synthetic own'}]);
 // Ownership is rechecked after provider list; a moved address is never emitted.
 onListAddresses=()=>c.query("UPDATE user_addresses SET company_id=$1 WHERE user_id=$2 AND twilio_address_sid='ADown'",[foreign,owner]);
 try{const moved=await request('/api/twilio/addresses');assert.deepEqual(await moved.json(),[]);}
 finally{onListAddresses=undefined;await c.query("UPDATE user_addresses SET company_id=$1 WHERE user_id=$2 AND twilio_address_sid='ADown'",[co,owner]);}
 const beforeForged=calls.length;
 for(const body of [{addressSid:'ADforeign'},{addressSid:'ADmissing'},{bundleSid:'BUforeign'}]){
  const denied=await request('/api/phone-numbers/buy',owner,co,{phoneNumber:'+61000000000',country:'AU',...body});assert.equal(denied.status,403,await denied.clone().text());
 }
 assert.equal(calls.length,beforeForged,'foreign identifiers refused before provider lookup');
 bundleRequired=true;
 try{assert.equal((await request('/api/phone-numbers/buy',owner,co,{phoneNumber:'+61000000000',country:'AU'})).status,409);}
 finally{bundleRequired=false;}
 assert.equal(calls.at(-1),'requirements');
 const created=await request('/api/user/addresses',owner,co,address);assert.equal(created.status,201,await created.clone().text());const item=await created.json();assert.equal(item.companyId,co);
 assert.equal((await request('/api/user/addresses/'+item.id+'/refresh')).status,200);
 onGetAddress=()=>c.query("UPDATE user_addresses SET company_id=$1 WHERE id=$2",[foreign,item.id]);
 try{assert.equal((await request('/api/user/addresses/'+item.id+'/refresh')).status,404);}
 finally{onGetAddress=undefined;await c.query("UPDATE user_addresses SET company_id=$1 WHERE id=$2",[co,item.id]);}
 const before=calls.length;await c.query("UPDATE user_subscriptions SET current_period_end=now()-interval '1 day' WHERE id=$1",[sub]);assert.equal((await request('/api/phone-numbers/search?country=AU')).status,403);assert.equal(calls.length,before);
 // Existing local inventory remains accessible even without a native grant.
 assert.equal((await request('/api/user/addresses')).status,200);assert.equal(calls.length,before);
 await set('nativeManaged');
 // Real provider requirements fake pauses, withdraw current role before buy.
 onRequirements=async()=>c.query("UPDATE user_company_memberships SET role='member' WHERE user_id=$1 AND company_id=$2",[owner,co]);
 try{
  const purchase=await request('/api/phone-numbers/buy',owner,co,{phoneNumber:'+61000000000',country:'AU'});assert.equal(purchase.status,403,await purchase.clone().text());
 }finally{onRequirements=undefined;await c.query("UPDATE user_company_memberships SET role='owner' WHERE user_id=$1 AND company_id=$2",[owner,co]);}
 assert.equal(calls.at(-1),'requirements');assert.ok(!calls.includes('BUY_MUST_NOT_RUN'));assert.ok(!calls.includes('BORROWED_MUST_NOT_RUN'));
 const revoke=()=>c.query("UPDATE user_company_memberships SET role='member' WHERE user_id=$1 AND company_id=$2",[owner,co]);
 const restore=()=>c.query("UPDATE user_company_memberships SET role='owner' WHERE user_id=$1 AND company_id=$2",[owner,co]);
 onBuy=revoke;
 try{assert.equal((await request('/api/phone-numbers/buy',owner,co,{phoneNumber:'+61000000000',country:'AU'})).status,403);}
 finally{onBuy=undefined;await restore();}
 assert.deepEqual(calls.slice(-2),['syntheticBuy','syntheticRelease']);
 assert.equal((await c.query("SELECT count(*)::int n FROM phone_numbers WHERE user_id=$1",[owner])).rows[0].n,0);
 assert.equal((await c.query("SELECT credits FROM users WHERE id=$1",[owner])).rows[0].credits,1000);
 onAddressCreate=revoke;
 try{assert.equal((await request('/api/user/addresses',owner,co,address)).status,403);}
 finally{onAddressCreate=undefined;await restore();}
 assert.deepEqual(calls.slice(-2),['createAddress','deleteAddress']);
 assert.equal((await c.query("SELECT count(*)::int n FROM user_addresses WHERE user_id=$1 AND company_id=$2",[owner,co])).rows[0].n,2);

 const {ElevenLabsPoolService}=await import('../../server/services/elevenlabs-pool.ts');
 const {ElevenLabsService}=await import('../../server/services/elevenlabs.ts');
 const credential=(await c.query("INSERT INTO eleven_labs_credentials(name,api_key) VALUES('Synthetic','synthetic-only-key') RETURNING id")).rows[0].id;
 const originalCredential=ElevenLabsPoolService.getUserCredential,originalSync=ElevenLabsService.prototype.syncPhoneNumberToElevenLabs;
 ElevenLabsPoolService.getUserCredential=async()=>({id:credential,name:'Synthetic',apiKey:'synthetic-only-key'});
 ElevenLabsService.prototype.syncPhoneNumberToElevenLabs=async()=>{calls.push('syntheticSync');return {phone_number_id:'ELsynthetic'};};
 process.env.TWILIO_ACCOUNT_SID='ACsynthetic-only';process.env.TWILIO_AUTH_TOKEN='synthetic-only';
 onBuy=async(args)=>{assert.equal(args.addressSid,'ADown');assert.equal(args.bundleSid,undefined);};
 try{
  const legitimate=await request('/api/phone-numbers/buy',owner,co,{phoneNumber:'+61000000001',country:'AU',addressSid:'ADown'});
  assert.equal(legitimate.status,200,await legitimate.clone().text());
  const saved=await legitimate.json();assert.equal(saved.companyId,co);assert.equal(saved.elevenLabsPhoneNumberId,'ELsynthetic');
  const p=(await c.query("SELECT company_id::text FROM phone_numbers WHERE id=$1",[saved.id])).rows[0];
  const rental=(await c.query("SELECT company_id::text,credits_charged FROM phone_number_rentals WHERE phone_number_id=$1",[saved.id])).rows[0];
  const debit=(await c.query("SELECT company_id::text,amount FROM credit_transactions WHERE user_id=$1 AND type='debit'",[owner])).rows[0];
  assert.equal(p.company_id,co);assert.equal(rental.company_id,co);assert.equal(debit.company_id,co);assert.equal(debit.amount,50);assert.equal(rental.credits_charged,50);
  assert.equal((await c.query("SELECT credits FROM users WHERE id=$1",[owner])).rows[0].credits,950);
 }finally{onBuy=undefined;ElevenLabsPoolService.getUserCredential=originalCredential;ElevenLabsService.prototype.syncPhoneNumberToElevenLabs=originalSync;}

 // The mounted native preview paths must not bypass the exact same commercial
 // authority. Only controlled stand-ins are reachable; no text leaves loopback.
 const {OpenAIPoolService}=await import('../../server/engines/plivo/services/openai-pool.service.ts');
 const oldOpenAI=OpenAIPoolService.getLeastLoadedCredential,oldPreview=ElevenLabsService.prototype.generateVoicePreview,guardedFetch=globalThis.fetch;
 const previewCalls=[];let credentialHook,previewHook,openAIHook;
 ElevenLabsPoolService.getUserCredential=async()=>{previewCalls.push('elevenCredential');if(credentialHook)await credentialHook();return {id:credential,apiKey:'synthetic-only-key'};};
 OpenAIPoolService.getLeastLoadedCredential=async()=>{previewCalls.push('openAICredential');if(credentialHook)await credentialHook();return {apiKey:'synthetic-only-key'};};
 ElevenLabsService.prototype.generateVoicePreview=async()=>{previewCalls.push('elevenPreview');if(previewHook)await previewHook();return Buffer.from('synthetic-audio');};
 globalThis.fetch=async(input,...args)=>{
  const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
  if(url.hostname!=='api.openai.com')return guardedFetch(input,...args);
  assert.ok(['/v1/audio/speech','/v1/chat/completions'].includes(url.pathname));previewCalls.push(url.pathname);
  if(openAIHook)return openAIHook();
  return new Response('synthetic-audio',{status:200});
 };
 const paths=['/api/voices/preview','/api/openai/voices/preview'],bodyFor=p=>({voiceId:p.includes('openai')?'alloy':'synthetic_voice',text:'Synthetic'});
 try{
  for(const plan of ['pluginByok','pluginManaged','legacy']){
   await set(plan);for(const p of paths)assert.equal((await request(p,owner,co,bodyFor(p))).status,403);
  }
  await set('nativeManaged');await c.query("UPDATE user_subscriptions SET current_period_end=now()-interval '1 day' WHERE id=$1",[sub]);
  for(const p of paths)assert.equal((await request(p,owner,co,bodyFor(p))).status,403);
  await set('nativeManaged');
  for(const p of paths){
   assert.equal((await request(p,member,co,bodyFor(p))).status,403);
   assert.equal((await request(p,owner,foreign,bodyFor(p))).status,403);
  }
  assert.equal(previewCalls.length,0);
  // A valid native owner/admin may reach the synthetic preview transport.
  for(const p of paths){
   const audio=await request(p,admin,co,bodyFor(p));assert.equal(audio.status,200,await audio.clone().text());assert.equal(audio.headers.get('cache-control'),'no-store');
  }
  assert.deepEqual(previewCalls,['elevenCredential','elevenPreview','openAICredential','/v1/audio/speech']);
  const count=previewCalls.length;
  assert.equal((await request('/api/voices/preview',owner,co,{voiceId:'../foreign',text:'Synthetic'})).status,400);assert.equal(previewCalls.length,count);
  // Revocation during credential await prevents any provider call.
  for(const p of paths){
   const before=previewCalls.length;credentialHook=revoke;
   try{assert.equal((await request(p,owner,co,bodyFor(p))).status,403);}
   finally{credentialHook=undefined;await restore();}
   assert.equal(previewCalls.length,before+1);
  }
  // An already-attempted response is never disclosed to a revoked actor.
  previewHook=revoke;
  try{const denied=await request(paths[0],owner,co,bodyFor(paths[0]));assert.equal(denied.status,403);assert.match(denied.headers.get('content-type'),/json/);}
  finally{previewHook=undefined;await restore();}
  // The first failed synthetic audio-model attempt revokes authority;
  // no second model request or fallback TTS is issued.
  const before=previewCalls.length;openAIHook=async()=>{await revoke();return new Response('synthetic unavailable',{status:503});};
  try{assert.equal((await request(paths[1],owner,co,{voiceId:'ballad',text:'Synthetic'})).status,403);}
  finally{openAIHook=undefined;await restore();}
  assert.deepEqual(previewCalls.slice(before),['openAICredential','/v1/chat/completions']);
  // Exercise the actual ElevenLabs TTS method (rather than its earlier stand-in)
  // and both mounted routes with marker text, provider body and transport error.
  const {logger}=await import('../../server/utils/logger.ts'),savedInfo=logger.info,savedWarn=logger.warn,savedError=logger.error;
  const captured=[],promptMarker='PRIVATE_PREVIEW_TEXT_MARKER',bodyMarker='PRIVATE_PROVIDER_BODY_MARKER',errorMarker='PRIVATE_TRANSPORT_ERROR_MARKER';
  const capture=(...args)=>captured.push(args.map(v=>v instanceof Error?String(v.stack):typeof v==='string'?v:JSON.stringify(v)).join(' '));
  logger.info=capture;logger.warn=capture;logger.error=capture;
  ElevenLabsService.prototype.generateVoicePreview=oldPreview;
  let fakeMode='rejected';
  globalThis.fetch=async(input,...args)=>{
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
   if(url.hostname!=='api.openai.com'&&url.hostname!=='api.elevenlabs.io')return guardedFetch(input,...args);
   if(fakeMode==='transport')throw Error(errorMarker);
   if(fakeMode==='rejected')return new Response(bodyMarker,{status:429});
   return new Response('synthetic-verified-audio',{status:200});
  };
  try{
   const params={voiceId:'synthetic_voice',text:promptMarker,modelId:'synthetic_model'};
   for(const mode of ['rejected','transport']){
    fakeMode=mode;
    await assert.rejects(new ElevenLabsService('synthetic-only-key').generateVoicePreview(params),error=>{
     assert.doesNotMatch(String(error),new RegExp(promptMarker+'|'+bodyMarker+'|'+errorMarker));return true;
    });
    for(const p of paths){
     const denied=await request(p,owner,co,{...bodyFor(p),text:promptMarker});
     assert.equal(denied.status,500);assert.deepEqual(await denied.json(),{error:'Failed to generate voice preview'});
    }
   }
   fakeMode='good';
   for(const p of paths){
    const audio=await request(p,owner,co,{...bodyFor(p),text:promptMarker});
    assert.equal(audio.status,200);assert.equal(await audio.text(),'synthetic-verified-audio');
   }
   const logs=captured.join(' ');
   assert.doesNotMatch(logs,new RegExp(promptMarker+'|'+bodyMarker+'|'+errorMarker));
   assert.match(logs,/ElevenLabs voice preview rejected: HTTP 429/);
   assert.match(logs,/OpenAI speech preview rejected: HTTP 429/);
  }finally{logger.info=savedInfo;logger.warn=savedWarn;logger.error=savedError;}
 }finally{ElevenLabsPoolService.getUserCredential=originalCredential;ElevenLabsService.prototype.generateVoicePreview=oldPreview;OpenAIPoolService.getLeastLoadedCredential=oldOpenAI;globalThis.fetch=guardedFetch;}

});
