// Front Desk (WordPress plugin) connection: central-pairing/1 and tzfd-ai/1 as the plugin speaks them.
// Secrets here are generated at run time; nothing is a real credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac, randomBytes} from 'node:crypto';
import {createFrontDeskService} from '../../server/infrastructure/front-desk/service.ts';
import {createPaidSiteGrantStore} from '../../server/infrastructure/front-desk/paid-grant-store.ts';
import {
 sign, generatePairingCode, generateSiteSecret, pairingCodeHash, verifyRequestSignature, AI_CONTRACT, PAIRING_CONTRACT, CONSENT_VERSION,
} from '../../server/infrastructure/front-desk/contract.ts';
import {createOpenAiFrontDeskModel} from '../../server/infrastructure/front-desk/openai-model.ts';
import {createFreeAiMeter, createMemoryFreeAiBudgetStore, readFreeAiConfig} from '../../server/infrastructure/front-desk/free-ai-budget.ts';

const COMPANY = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const SITE = 'a'.repeat(32);
const FEATURE = 'https://superchargedat.work/api/tzfd/v1/ai';
const fakeGrant=(companyId,tier='assistant',origin='plugin')=>tier==='free'?null:{companyId,tier,origin,funding:'byok',currency:'AUD',catalogueVersion:'2026-12-19',subscriptionId:'sub',planId:'plan'};
const hex = (n) => randomBytes(n).toString('hex');

function memoryStore(clock = Date.now) {
 const rows = new Map();
 const nonces = new Map();
 return {
  rows,
  async createConnection(r) { rows.set(r.id, {...r, status: 'pending', siteId: null}); },
  async listConnections(c) { return [...rows.values()].filter((r) => r.companyId === c).map((r) => ({id: r.id, status: r.status})); },
  async setPairingCode(c, id, h) { const r = rows.get(id); if (!r || r.companyId !== c || r.status === 'revoked') return false; r.pairingCodeHash = h; return true; },
  async revokeConnection(c, id) { const r = rows.get(id); if (!r || r.companyId !== c) return false; r.status = 'revoked'; return true; },
  async claimPairing(h, site, prepare) {
   const r = [...rows.values()].find((x) => x.pairingCodeHash === h && x.status !== 'revoked');
   if (!r) return {ok: false, reason: 'unknown_code'};
   const holder = [...rows.values()].find((x) => x.status === 'active' && x.siteId === site && x.id !== r.id);
   if (holder && holder.companyId !== r.companyId) return {ok: false, reason: 'site_in_use'};
   if (!prepare({id: r.id, companyId: r.companyId, secretCiphertext: r.secretCiphertext})) return {ok: false, reason: 'unavailable'};
   if (holder) holder.status = 'revoked';
   r.status = 'active'; r.siteId = site; r.pairingCodeHash = null; r.pairingRevision=String(Number(r.pairingRevision??1767225600)+1);
   return {ok: true, connection: {id: r.id, companyId: r.companyId, secretCiphertext: r.secretCiphertext,pairingRevision:r.pairingRevision}};
  },
  async findActiveBySite(site) {
   const r = [...rows.values()].find((x) => x.status === 'active' && x.siteId === site);
   return r ? {id: r.id, companyId: r.companyId, secretCiphertext: r.secretCiphertext,pairingRevision:r.pairingRevision} : null;
  },
  async useNonce(site, n, expiresAt) {
   for (const [key, expiry] of nonces) if (expiry <= clock()) nonces.delete(key);
   const k = `${site}:${n}`;
   if (nonces.has(k)) return false;
   nonces.set(k, expiresAt.getTime());
   return true;
  },
  async touch() {},
 };
}

function setup({model, allowRequest, now = () => Date.now(), meter, plans, paidAccess, paidGrantRevision, paidDispatch} = {}) {
 const store = memoryStore(now);
 const budget = createMemoryFreeAiBudgetStore({clock: now});
 const service = createFrontDeskService({
  meter: meter === undefined ? createFreeAiMeter({store: budget, config: readFreeAiConfig({}), clock: now}) : meter,
  store, plans, paidAccess, paidGrantRevision, paidDispatch,
  crypto: {encrypt: (x) => `enc:${x}`, decrypt: (x) => x.slice(4)},
  model: model === undefined ? {
   answer: async ({question}) => ({text: `Answer: ${question}`, tokensIn: 5, tokensOut: 3}),
   embed: async () => ({embedding: [0.1234567, 1], tokens: 2}),
  } : model,
  featureEndpoint: FEATURE, clock: now, allowRequest,
 });
 return {store, service, budget};
}

const pairBody = (code, nonce = hex(16), site = SITE) => JSON.stringify({contract: PAIRING_CONTRACT, site, nonce, code});

// The plugin's own check (TZFD_Central_Tenant::sign): "sha256=" + HMAC-SHA256 hex over "<ts>.<nonce>.<body>".
const phpSign = (secret, ts, nonce, body) => `sha256=${createHmac('sha256', secret).update(`${ts}.${nonce}.${body}`).digest('hex')}`;

async function paired(opts) {
 const s = setup({plans: {async planLevel() { return 'free'; }}, paidAccess: async () => null, ...opts});
 const c = await s.service.createConnection(COMPANY, 'user-1', 'Main site');
 const r = await s.service.pair(pairBody(c.pairingCode), {'X-TZFD-Contract': PAIRING_CONTRACT});
 assert.equal(r.status, 200);
 return {...s, secret: c.siteSecret, conn: c};
}

function aiRequest(secret, {feature = 'faq.answer', payload = {question: 'Open on Sunday?', lang: 'en'}, scopes = ['faq.read'], site = SITE, ts, nonce = hex(16), contract = AI_CONTRACT, bodySite} = {}) {
 const body = JSON.stringify({contract: AI_CONTRACT, site: bodySite ?? site, feature, consent: {version: CONSENT_VERSION, scopes}, payload});
 const t = String(ts ?? Math.floor(Date.now() / 1000));
 return {body, nonce, headers: {
  'Content-Type': 'application/json', 'X-TZFD-Contract': contract, 'X-TZFD-Site': site,
  'X-TZFD-Timestamp': t, 'X-TZFD-Nonce': nonce, 'X-TZFD-Signature': phpSign(secret, t, nonce, body),
 }};
}

// ---- contract helpers ----

test('signature format matches the plugin', () => {
 const secret = hex(32);
 assert.equal(sign(secret, '1700000000', 'n'.repeat(32), '{}'), phpSign(secret, '1700000000', 'n'.repeat(32), '{}'));
 assert.match(generateSiteSecret(), /^[0-9a-f]{64}$/);
 assert.match(generatePairingCode(), /^TZFD(-[A-HJ-NP-Z2-9]{4}){4}$/);
 assert.equal(pairingCodeHash(' tzfd-abcd '), pairingCodeHash('TZFD-ABCD'));
});

test('request signatures outside five minutes or with a bad nonce are refused', () => {
 const secret = hex(32);
 const now = 1_800_000_000;
 const ok = aiRequest(secret, {ts: now});
 const lower = Object.fromEntries(Object.entries(ok.headers).map(([k, v]) => [k.toLowerCase(), v]));
 assert.equal(verifyRequestSignature(secret, lower, ok.body, now).ok, true);
 assert.deepEqual(verifyRequestSignature(secret, lower, ok.body, now + 301), {ok: false, reason: 'stale'});
 assert.deepEqual(verifyRequestSignature(secret, {...lower, 'x-tzfd-nonce': 'zz'}, ok.body, now), {ok: false, reason: 'nonce_invalid'});
 assert.deepEqual(verifyRequestSignature(hex(32), lower, ok.body, now), {ok: false, reason: 'bad_signature'});
});

// ---- pairing ----

test('pairing answers the eight signed fields with the nonce echoed', async () => {
 const s = setup();
 const c = await s.service.createConnection(COMPANY, 'user-1', 'Main\u0000 site');
 assert.equal(c.label, 'Main site');
 const nonce = hex(16);
 const r = await s.service.pair(pairBody(c.pairingCode, nonce), {'x-tzfd-contract': PAIRING_CONTRACT});
 assert.equal(r.status, 200);
 const body = JSON.parse(r.body);
 assert.deepEqual(Object.keys(body), ['contract', 'site', 'company_uuid', 'operations', 'nonce', 'issued_at', 'expires_at', 'feature_endpoint']);
 assert.equal(body.company_uuid, COMPANY);
 assert.equal(body.site, SITE);
 assert.equal(body.nonce, nonce);
 assert.deepEqual(body.operations, ['hosted.request']);
 assert.equal(body.feature_endpoint, FEATURE);
 assert.ok(body.expires_at - body.issued_at <= 3600 && body.expires_at > body.issued_at);
 assert.equal(r.headers['X-TZFD-Nonce'], nonce);
 assert.equal(r.headers['X-TZFD-Signature'], phpSign(c.siteSecret, r.headers['X-TZFD-Timestamp'], nonce, r.body));
});

test('a pairing code works once, and bad input is refused', async () => {
 const s = setup();
 const c = await s.service.createConnection(COMPANY, 'u', 'x');
 assert.equal((await s.service.pair(pairBody(c.pairingCode), {})).status, 200);
 assert.equal((await s.service.pair(pairBody(c.pairingCode), {})).status, 404);
 assert.equal((await s.service.pair('', {})).status, 400);
 assert.equal((await s.service.pair('not json', {})).status, 400);
 assert.equal((await s.service.pair(pairBody('bad code!'), {})).status, 400);
 assert.equal((await s.service.pair(JSON.stringify({contract: 'other/1', site: SITE, nonce: hex(16), code: 'ABCDEF'}), {})).status, 400);
 assert.equal((await s.service.pair(pairBody('ABCDEFG'), {'x-tzfd-contract': 'other/1'})).status, 400);
});

test('a site already paired to another company cannot be taken over', async () => {
 const s = setup();
 const a = await s.service.createConnection(COMPANY, 'u', 'a');
 const b = await s.service.createConnection(OTHER, 'u', 'b');
 assert.equal((await s.service.pair(pairBody(a.pairingCode), {})).status, 200);
 const r = await s.service.pair(pairBody(b.pairingCode), {});
 assert.equal(r.status, 409);
 assert.deepEqual(JSON.parse(r.body), {error: 'site_in_use'});
});

test('a revoked connection stops answering, and a new code re-pairs it', async () => {
 const {service, conn, secret} = await paired();
 assert.equal(await service.revokeConnection(OTHER, conn.id), false);
 assert.equal(await service.revokeConnection(COMPANY, conn.id), true);
 const q = aiRequest(secret);
 assert.equal((await service.handleAi(q.body, q.headers)).status, 401);
 assert.equal(await service.newPairingCode(COMPANY, conn.id), null);
});

// ---- AI calls ----

test('Free faq.answer is signed plan_required before the model or meter is used', async () => {
 let modelCalls = 0, meterCalls = 0;
 const {service, secret} = await paired({
  model: {async answer() { modelCalls++; return {text: 'unexpected'}; }, async embed() { modelCalls++; return {embedding: [1]}; }},
  meter: {async run() { meterCalls++; return {ok: true, value: {text: 'unexpected'}}; }},
 });
 const q = aiRequest(secret);
 const r = await service.handleAi(Buffer.from(q.body), q.headers);
 assert.equal(r.status, 200);
 const body = JSON.parse(r.body);
 assert.equal(body.contract, AI_CONTRACT);
 assert.equal(body.site, SITE);
 assert.equal(body.status, 'service_error');
 assert.deepEqual(body.data, {reason: 'plan_required'});
 assert.equal(modelCalls, 0);
 assert.equal(meterCalls, 0);
 assert.equal(r.headers['X-TZFD-Nonce'], q.nonce);
 assert.equal(r.headers['X-TZFD-Signature'], phpSign(secret, r.headers['X-TZFD-Timestamp'], q.nonce, r.body));
});

test('paid faq.embed_query remains unavailable before provider or meter dispatch', async () => {
 let modelCalls = 0, meterCalls = 0;
 const {service, secret} = await paired({
  plans: {async planLevel() { return 'assistant'; }}, paidAccess: async c => fakeGrant(c),
  model: {async answer() { modelCalls++; return {text: 'unexpected'}; }, async embed() { modelCalls++; return {embedding: [1]}; }},
  meter: {async run() { meterCalls++; return {ok: true, value: {embedding: [1]}}; }},
 });
 const q = aiRequest(secret, {feature: 'faq.embed_query', payload: {text: 'hours'}});
 const r = await service.handleAi(q.body, q.headers);
 assert.equal(JSON.parse(r.body).status, 'service_error');
 assert.deepEqual(JSON.parse(r.body).data, {reason: 'feature_unavailable'});
 assert.equal(modelCalls, 0);
 assert.equal(meterCalls, 0);
});

test('replay, stale time, wrong key, unknown site and header/body site mismatch are unauthorised', async () => {
 const {service, secret} = await paired();
 const q = aiRequest(secret);
 assert.equal((await service.handleAi(q.body, q.headers)).status, 200);
 assert.equal((await service.handleAi(q.body, q.headers)).status, 401);
 const stale = aiRequest(secret, {ts: Math.floor(Date.now() / 1000) - 600});
 assert.equal((await service.handleAi(stale.body, stale.headers)).status, 401);
 const forged = aiRequest(hex(32));
 assert.equal((await service.handleAi(forged.body, forged.headers)).status, 401);
 const unknown = aiRequest(secret, {site: 'b'.repeat(32)});
 assert.equal((await service.handleAi(unknown.body, unknown.headers)).status, 401);
 const mismatch = aiRequest(secret, {bodySite: 'c'.repeat(32)});
 assert.equal((await service.handleAi(mismatch.body, mismatch.headers)).status, 401);
});

test('a forged request does not burn a real nonce', async () => {
 const {service, secret} = await paired();
 const real = aiRequest(secret);
 const forged = {...real, headers: {...real.headers, 'X-TZFD-Signature': phpSign(hex(32), real.headers['X-TZFD-Timestamp'], real.nonce, real.body)}};
 assert.equal((await service.handleAi(forged.body, forged.headers)).status, 401);
 assert.equal((await service.handleAi(real.body, real.headers)).status, 200);
});

test('contract, scope, rate limit and unavailable legacy routes answer signed statuses', async () => {
 const statusOf = async (s, q) => JSON.parse((await s.service.handleAi(q.body, q.headers)).body).status;
 let s = await paired();
 assert.equal(await statusOf(s, aiRequest(s.secret, {contract: 'tzfd-ai/2'})), 'contract_unsupported');
 assert.equal(await statusOf(s, aiRequest(s.secret, {scopes: []})), 'service_error');
 assert.equal(await statusOf(s, aiRequest(s.secret, {feature: 'agent.run', scopes: ['booking.read', 'booking.write', 'customer.read']})), 'service_error');
 assert.equal(await statusOf(s, aiRequest(s.secret, {payload: {question: ''}})), 'service_error');
 s = await paired({plans: {async planLevel() { return 'assistant'; }}, paidAccess: async c => fakeGrant(c), allowRequest: () => false});
 assert.equal(await statusOf(s, aiRequest(s.secret, {feature: 'assistant.turn', scopes: ['faq.read', 'customer.read']})), 'allowance_exhausted');
 s = await paired({model: null});
 assert.equal(await statusOf(s, aiRequest(s.secret)), 'service_error');
 s = await paired({model: {answer: async () => { throw new Error('down'); }, embed: async () => ({embedding: []})}});
 assert.equal(await statusOf(s, aiRequest(s.secret)), 'service_error');
});

test('paid admission uses the bound company and current plan; unsupported features never call the provider', async () => {
 let level = 'free';
 let providerCalls = 0;
 const lookups = [];
 const s = await paired({
  plans: {async planLevel() { throw Error('legacy projection must not be read'); }},
  paidAccess: async c => {lookups.push(c);return fakeGrant(c,level);},
  model: {async answer() { providerCalls++; throw new Error('unexpected'); }, async embed() { providerCalls++; throw new Error('unexpected'); }},
 });
 const ask = async (feature, scopes, payload = {}) => {
  const q = aiRequest(s.secret, {feature, scopes, payload});
  const r = await s.service.handleAi(q.body, q.headers);
  assert.equal(r.status, 200);
  assert.equal(r.headers['X-TZFD-Signature'], phpSign(s.secret, r.headers['X-TZFD-Timestamp'], q.nonce, r.body));
  return JSON.parse(r.body);
 };
 const assistant = ['faq.read', 'customer.read'];
 const team = ['booking.read', 'booking.write', 'customer.read'];
 assert.deepEqual((await ask('assistant.turn', assistant, {companyId: OTHER, plan_level: 'agent_team'})).data, {reason: 'plan_required'});
 level = 'assistant';
 assert.deepEqual((await ask('assistant.turn', assistant)).data, {reason: 'feature_unavailable'});
 assert.deepEqual((await ask('agent.run', team)).data, {reason: 'plan_required'});
 level = 'agent_team';
 assert.deepEqual((await ask('agent.run', team)).data, {reason: 'feature_unavailable'});
 assert.deepEqual((await ask('assistant.turn', assistant)).data, {reason: 'feature_unavailable'});
 level = 'free';
 assert.deepEqual((await ask('assistant.turn', assistant)).data, {reason: 'plan_required'});
 assert.deepEqual(lookups, Array(6).fill(COMPANY));
 assert.deepEqual((await ask('faq.suggest_batch', ['faq.read'])).data, {reason: 'feature_unavailable'});
 assert.deepEqual((await ask('insight.monthly', ['reports.read'])).data, {reason: 'plan_required'});
 for (const name of ['constructor', 'toString', '__proto__']) assert.equal((await ask(name, [])).status, 'service_error');
 assert.equal(providerCalls, 0);
 const unavailable = await paired({paidAccess: async()=>{throw Error('down');}});
 const q = aiRequest(unavailable.secret, {feature: 'assistant.turn', scopes: assistant});
 assert.deepEqual(JSON.parse((await unavailable.service.handleAi(q.body, q.headers)).body).data, {reason: 'plan_unavailable'});
 const noStore = await paired({paidAccess: undefined});
 const q2 = aiRequest(noStore.secret, {feature: 'assistant.turn', scopes: assistant});
 assert.deepEqual(JSON.parse((await noStore.service.handleAi(q2.body, q2.headers)).body).data, {reason: 'plan_unavailable'});
});

test('monthly insight uses fixed aggregate categories, no model and no meter', async () => {
 const {service, secret} = await paired({plans: {async planLevel() { return 'assistant'; }}, paidAccess: async c => fakeGrant(c), model: null, meter: null});
 const row = {section:'Enquiries by source', label:'web', count:5, base:12};
 const payload = {month:'2026-11',base:12,rows:[row,{section:'Call outcomes',label:'missed',count:6,base:15}]};
 const ask = async (value, scopes = ['reports.read']) => {
  const q = aiRequest(secret,{feature:'insight.monthly',payload:value,scopes});
  const r = await service.handleAi(q.body,q.headers);
  assert.equal(r.status,200);
  assert.equal(r.headers['X-TZFD-Signature'],phpSign(secret,r.headers['X-TZFD-Timestamp'],q.nonce,r.body));
  return JSON.parse(r.body);
 };
 const ok = await ask(payload);
 assert.equal(ok.status,'ok');
 assert.equal(ok.data.summary,'Call outcomes — missed: 6 of 15. Enquiries by source — web: 5 of 12.');
 assert.equal(ok.usage.tokens_in,0);
 assert.equal(ok.usage.tokens_out,0);
 for (const bad of [
  {...payload,base:9}, {...payload,month:'2026-13'}, {...payload,companyId:OTHER},
  {...payload,rows:[{...row,count:4}]}, {...payload,rows:[{...row,count:13}]},
  {...payload,rows:[{...row,label:'name@example.test'}]}, {...payload,rows:[{...row,extra:'private'}]},
  {...payload,rows:[row,row]}, {...payload,rows:[row,{...row,label:'phone',count:8}]},
  {...payload,rows:[{...row,base:13}]}, {...payload,rows:[{...row,section:'constructor'}]},
 ]) assert.deepEqual((await ask(bad)).data,{reason:'invalid_payload'});
 assert.equal((await ask(payload,['faq.read'])).status,'service_error');
 const replay = aiRequest(secret,{feature:'insight.monthly',payload,scopes:['reports.read']});
 assert.equal((await service.handleAi(replay.body,replay.headers)).status,200);
 assert.equal((await service.handleAi(replay.body,replay.headers)).status,401);
});

test('oversized and empty requests are refused before any lookup', async () => {
 const {service} = setup();
 assert.equal((await service.handleAi('x'.repeat(16385), {})).status, 413);
 assert.equal((await service.handleAi('', {})).status, 400);
});

// ---- model ----

test('the hosted model is off without an OpenAI key', () => {
 assert.equal(createOpenAiFrontDeskModel({env: {}}), null);
 assert.equal(typeof createOpenAiFrontDeskModel({env: {OPENAI_API_KEY: 'test-only'}})?.answer, 'function');
});

test('the hosted model sends the question and reads the answer', async () => {
 const calls = [];
 const model = createOpenAiFrontDeskModel({env: {OPENAI_API_KEY: 'test-only'}, fetchImpl: async (url, init) => {
  calls.push({url, body: JSON.parse(init.body)});
  return new Response(JSON.stringify({choices: [{message: {content: ' We open at 8. '}}], usage: {prompt_tokens: 9, completion_tokens: 4}}), {status: 200});
 }});
 const out = await model.answer({question: 'When do you open?', lang: 'en'});
 assert.equal(out.text.trim(), 'We open at 8.');
 assert.match(calls[0].url, /\/chat\/completions$/);
 assert.ok(JSON.stringify(calls[0].body.messages).includes('When do you open?'));
});

// Production deletes expired nonce rows before insertion. Exercise that behavior with a fake clock.
test('future-skewed AI signatures cannot replay before their acceptance window ends', async () => {
 const start = Date.UTC(2026, 11, 14);
 let now = start;
 const {service, secret} = await paired({now: () => now});
 const q = aiRequest(secret, {ts: start / 1000 + 300});
 assert.equal((await service.handleAi(q.body, q.headers)).status, 200);
 now = start + 361_000;
 assert.equal((await service.handleAi(q.body, q.headers)).status, 401);
 now = start + 600_000;
 assert.equal((await service.handleAi(q.body, q.headers)).status, 401);
 now = start + 601_000;
 assert.equal((await service.handleAi(q.body, q.headers)).status, 401);
});

test('future-skewed entitlement checks cannot reuse a nonce within the accepted window', async () => {
 const start = Date.UTC(2026, 11, 14);
 let now = start;
 const {service, secret} = await paired({now: () => now, plans: {planLevel: async () => 'free'}});
 const headers = {'X-TZFD-Contract': 'tzfd-entitlements/1', 'X-TZFD-Site': SITE,
  'Authorization': 'Bearer ' + secret, 'X-TZFD-Timestamp': String(start / 1000 + 300), 'X-TZFD-Nonce': hex(16)};
 assert.equal((await service.entitlements(headers)).status, 200);
 now = start + 361_000;
 assert.equal((await service.entitlements(headers)).status, 409);
 now = start + 600_000;
 assert.equal((await service.entitlements(headers)).status, 409);
 now = start + 601_000;
 assert.equal((await service.entitlements(headers)).status, 400);
});

test('revocation during signed request nonce/touch prevents provider dispatch and deterministic output', async () => {
 let calls=0;
 const s=await paired({model:{async answer(){calls++;return {text:'unexpected'};},async embed(){calls++;return {embedding:[1]};}}});
 s.store.touch=async()=>{await s.service.revokeConnection(COMPANY,s.conn.id);};
 const q=aiRequest(s.secret);
 const result=await s.service.handleAi(q.body,q.headers);
 assert.equal(result.status,401);assert.deepEqual(JSON.parse(result.body),{error:'unauthorised'});assert.equal(calls,0);
 const d=await paired({model:null,meter:null});
 d.store.touch=async()=>{await d.service.revokeConnection(COMPANY,d.conn.id);};
 const monthly=aiRequest(d.secret,{feature:'insight.monthly',scopes:['reports.read'],payload:{month:'2026-11',base:12,rows:[{section:'Enquiries by source',label:'web',count:5,base:12}]}});
 assert.equal((await d.service.handleAi(monthly.body,monthly.headers)).status,401);
});
test('injected legacy model is never called for a paid FAQ request',async()=>{
 let calls=0;
 const s=await paired({plans:{async planLevel(){return 'agent_team';}},paidAccess:async c=>fakeGrant(c),model:{async answer(){calls++;return {text:'unexpected'};},async embed(){calls++;return {embedding:[1]};}}});
 const q=aiRequest(s.secret);const result=await s.service.handleAi(q.body,q.headers);
 assert.equal(result.status,200);assert.equal(JSON.parse(result.body).data.reason,'feature_unavailable');assert.equal(calls,0);
 assert.equal(s.budget.receipts().length,0);
});
test('injected embeddings are never invoked for legacy paid routes',async()=>{
 let calls=0;
 for(const embedding of [[1,NaN],[1,'2'],[Infinity],[Number.MAX_VALUE]]){
  const s=await paired({plans:{async planLevel(){return 'assistant';}},paidAccess:async c=>fakeGrant(c),model:{async answer(){throw Error('unexpected');},async embed(){calls++;return {embedding,tokens:2};}}});
  const q=aiRequest(s.secret,{feature:'faq.embed_query',payload:{text:'hours'}});
  const result=await s.service.handleAi(q.body,q.headers);
  assert.equal(result.status,200);assert.equal(JSON.parse(result.body).status,'service_error');assert.equal(JSON.parse(result.body).data.reason,'feature_unavailable');
 }
 assert.equal(calls,0);
});
test('binding lookup failure after initial authentication is unavailable, not a revocation',async()=>{
 const s=await paired();
 const original=s.store.findActiveBySite;let calls=0;
 s.store.findActiveBySite=async site=>{if(++calls>1)throw Error('temporary store failure');return original(site);};
 const q=aiRequest(s.secret);const result=await s.service.handleAi(q.body,q.headers);
 assert.equal(result.status,503);assert.deepEqual(JSON.parse(result.body),{error:'unavailable'});
});

test('revocation during an entitlement lookup suppresses the signed plan reply',async()=>{
 let s;
 s=await paired({paidAccess:async c=>{await s.service.revokeConnection(COMPANY,s.conn.id);return fakeGrant(c);}});
 const result=await s.service.entitlements({'X-TZFD-Contract':'tzfd-entitlements/1','X-TZFD-Site':SITE,'Authorization':'Bearer '+s.secret,'X-TZFD-Timestamp':String(Math.floor(Date.now()/1000)),'X-TZFD-Nonce':hex(16)});
 assert.equal(result.status,401);assert.deepEqual(JSON.parse(result.body),{error:'unauthorised'});
});

test('paid site dispatch uses only verified binding, live subscription and explicit grant; no Free model calls', async () => {
 const rid='00000000-0000-4000-8000-000000000011';
 const run='00000000-0000-4000-8000-000000000012';
 const usage={tokens_in:3,tokens_out:4,embedding_tokens:0,cache_hit:false};
 let level='agent_team', paid=true, grant=true, dispatches=0, observed;
 const s=await paired({plans:{async planLevel(c){assert.equal(c,COMPANY);return level;}},
  paidAccess:async c=>{assert.equal(c,COMPANY);return paid?fakeGrant(c,level):null;},
  paidGrantRevision:async p=>{assert.equal(p.companyId,COMPANY);return grant?`${p.pairingRevision}:1767225602.000001`:null;},
  paidDispatch:async ({principal,command,authorize})=>{
   dispatches++; observed=principal; assert.equal(await authorize(),true);
   if(command.kind==='assistant.draft') return {kind:'draft',text:'Draft only',runId:run,usage};
   return {kind:'run',runId:run,state:'queued',usage};
  },
  model:{async answer(){throw Error('Free model must not be called');},async embed(){throw Error('Free model must not be called');}}
 });
 const assistant=['faq.read','customer.read'], team=['booking.read','booking.write','customer.read'];
 const draft={operation:'draft',request_id:rid,text:'Draft a general service policy'};
 const start={operation:'start',request_id:rid,role:'front-desk-enquiry-reception',text:'Prepare an internal review'};
 const call=async (feature,scopes,payload)=>{
  const q=aiRequest(s.secret,{feature,scopes,payload});
  const r=await s.service.handleAi(q.body,q.headers);
  assert.equal(r.headers['X-TZFD-Signature'],phpSign(s.secret,r.headers['X-TZFD-Timestamp'],q.nonce,r.body));
  return JSON.parse(r.body);
 };
 let r=await call('assistant.turn',assistant,draft);
 assert.equal(r.status,'ok');assert.deepEqual(r.data,{kind:'draft',text:'Draft only',run_id:run});assert.deepEqual(r.usage,usage);
 assert.deepEqual(observed,{kind:'front_desk_site',companyId:COMPANY,connectionId:s.conn.id,siteId:SITE,pairingRevision:s.store.rows.get(s.conn.id).pairingRevision});
 r=await call('agent.run',team,start);assert.equal(r.status,'ok');assert.equal(r.data.state,'queued');
 r=await call('agent.run',team,{operation:'status',run_id:run});assert.equal(r.status,'ok');
 r=await call('agent.run',team,{operation:'status',request_id:rid});assert.equal(r.status,'ok');
 assert.equal((await call('agent.run',team,{operation:'status',request_id:rid,run_id:run})).data.reason,'invalid_payload');
 assert.equal((await call('assistant.turn',assistant,{...draft,companyId:OTHER})).data.reason,'invalid_payload');
 assert.equal((await call('agent.run',team,{...start,role:'admin'})).data.reason,'invalid_payload');
 assert.equal((await call('assistant.turn',assistant,{...draft,text:'Contact a@example.test'})).data.reason,'invalid_payload');
 level='assistant';assert.equal((await call('agent.run',team,start)).data.reason,'plan_required');
 grant=false;assert.equal((await call('assistant.turn',assistant,draft)).data.reason,'permission_denied');
 grant=true;paid=false;assert.equal((await call('assistant.turn',assistant,draft)).data.reason,'plan_required');
 assert.equal(dispatches,4);
});

test('paid dispatch discards output after live grant is withdrawn', async () => {
 let grant=true;
 const s=await paired({plans:{async planLevel(){return 'assistant';}},
 paidAccess:async c=>fakeGrant(c),paidGrantRevision:async p=>grant?`${p.pairingRevision}:1767225602.000001`:null,
 paidDispatch:async ({authorize})=>{
  assert.equal(await authorize(),true);grant=false;assert.equal(await authorize(),false);
  return {kind:'draft',text:'must not be delivered',runId:'00000000-0000-4000-8000-000000000012',usage:{tokens_in:1,tokens_out:1,embedding_tokens:0,cache_hit:false}};
 }});
 const q=aiRequest(s.secret,{feature:'assistant.turn',scopes:['faq.read','customer.read'],payload:{operation:'draft',request_id:'00000000-0000-4000-8000-000000000011',text:'Draft a policy'}});
 const r=JSON.parse((await s.service.handleAi(q.body,q.headers)).body);
 assert.equal(r.status,'service_error');assert.equal(r.data.reason,'permission_denied');
 assert.ok(!JSON.stringify(r).includes('must not be delivered'));
});

test('paid grant generation denial: persisted revision and exact lane, malformed and foreign binding fail closed',async()=>{
 const principal={kind:'front_desk_site',companyId:COMPANY,connectionId:'00000000-0000-4000-8000-000000000012',siteId:SITE,pairingRevision:'1767225601.000001'};
 const first=`${principal.pairingRevision}:1767225602.000001`;
 let row={assistant:true,team:false,revision:first,pairedAt:new Date('2026-01-01T00:00:00Z')};
 let fail=false;
 const read=async(co,work)=>work({async query(sql,args){
  assert.match(sql,/WHERE company_id=\$1::uuid AND id=\$2::uuid/);
  assert.match(sql,/site_id=\$3 AND status='active'.*paired_at IS NOT NULL AND extract\(epoch from paired_at\)::text=\$4/s);
  assert.doesNotMatch(sql,/UPDATE|INSERT|DELETE/);
  if(fail)throw Error('fake unavailable');
  return {rows:row&&co===COMPANY&&args[0]===COMPANY&&args[1]===principal.connectionId&&args[2]===SITE&&args[3]===principal.pairingRevision?[row]:[]};
 }});
 const store=createPaidSiteGrantStore(read),draft={kind:'assistant.draft'},start={kind:'team.start'};
 assert.equal(await store.allowedGeneration(principal,draft),first);
 assert.equal(await store.allowedGeneration(principal,start),null);
 assert.equal(await store.allowedGeneration(principal,{kind:'team.status'}),null);
 for(const p of [{...principal,companyId:OTHER},{...principal,connectionId:OTHER},{...principal,siteId:'other'},{...principal,pairingRevision:'1767225601.000002'}])assert.equal(await store.allowedGeneration(p,draft),null);
 for(const revision of [`${principal.pairingRevision}:none`,'1767225601.000002:1767225602.000001',`${principal.pairingRevision}:x`]){
  row={...row,revision};assert.equal(await store.allowedGeneration(principal,draft),null);
 }
 row={...row,revision:first,team:'false'};assert.equal(await store.allowedGeneration(principal,draft),null);
 row={...row,team:false};assert.equal(await store.allowedGeneration(principal,{kind:'unknown'}),null);
 fail=true;assert.equal(await store.allowedGeneration(principal,draft),null);
});

test('paid grant generation denial: missing, legacy boolean, malformed or changed revision before dispatch',async()=>{
 for(const mode of ['missing','old_boolean','unrecorded','foreign','changed','read_error']){
  let reads=0,dispatches=0;
  const s=await paired({paidAccess:async c=>fakeGrant(c),paidGrantRevision:async p=>{
   reads++;
   if(mode==='read_error')throw Error('fake unavailable');
   if(mode==='missing')return null;
   if(mode==='old_boolean')return true;
   if(mode==='unrecorded')return `${p.pairingRevision}:none`;
   if(mode==='foreign')return '1111111111:1767225602.000001';
   return `${p.pairingRevision}:1767225602.00000${reads===1?1:2}`;
  },paidDispatch:async()=>{dispatches++;assert.fail('dispatch must not be reached');}});
  const q=aiRequest(s.secret,{feature:'assistant.turn',scopes:['faq.read','customer.read'],payload:{operation:'draft',request_id:'00000000-0000-4000-8000-000000000011',text:'Draft a policy'}});
  const r=JSON.parse((await s.service.handleAi(q.body,q.headers)).body);
  assert.equal(r.data.reason,'permission_denied',mode);assert.equal(dispatches,0,mode);
 }
});

test('paid grant generation denial: same-pairing regrant or uncertain check never delivers in-flight result',async()=>{
 for(const mode of ['ABA','uncertainty']){
  let readState='initial';const observed=[];
  const s=await paired({paidAccess:async c=>fakeGrant(c,'agent_team'),paidGrantRevision:async(p,command)=>{
   observed.push(command.kind);assert.ok(Object.isFrozen(command));
   if(readState==='error')throw Error('fake read unavailable');
   return `${p.pairingRevision}:1767225602.00000${readState==='regranted'?2:1}`;
  },paidDispatch:async({command,authorize})=>{
   // Mock adapter only: never call a provider, grant, business action or actual runtime.
   assert.equal(command.kind,'team.status');assert.equal(await authorize(),true);
   readState=mode==='ABA'?'regranted':'error';assert.equal(await authorize(),false);
   readState='initial';assert.equal(await authorize(),false,'uncertainty/denial is latched for this request');
   return {kind:'run',runId:'00000000-0000-4000-8000-000000000012',state:'completed',usage:{tokens_in:0,tokens_out:0,embedding_tokens:0,cache_hit:false}};
  }});
  const q=aiRequest(s.secret,{feature:'agent.run',scopes:['booking.read','booking.write','customer.read'],payload:{operation:'status',run_id:'00000000-0000-4000-8000-000000000012'}});
  const r=JSON.parse((await s.service.handleAi(q.body,q.headers)).body);
  assert.equal(r.data.reason,'permission_denied');assert.ok(!JSON.stringify(r).includes('completed'));
  assert.ok(observed.every(kind=>kind==='team.status'));
 }
});
