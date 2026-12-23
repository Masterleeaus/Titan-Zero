// Front Desk plugin routes, mounted (#194 verification; the site HMAC contract itself is #477).
//
// The production handlers from server/routes/core/front-desk-plugin-handlers.ts run in a real Express app
// on a local port, behind the same raw-body JSON parser as server/index.ts, over the real Front Desk service
// and contract code. Only the store, plan store, crypto and model are in-memory fakes, so no database or
// network is used. Each test sends real HTTP requests signed the way the WordPress plugin signs them.
// Secrets are generated at run time; nothing here is a real credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac, randomBytes} from 'node:crypto';
import express from 'express';
import {createFrontDeskService} from '../../server/infrastructure/front-desk/service.ts';
import {AI_CONTRACT, CONSENT_VERSION, ENTITLEMENTS_CONTRACT, PAIRING_CONTRACT, sign} from '../../server/infrastructure/front-desk/contract.ts';
import {createFrontDeskPluginHandlers} from '../../server/routes/core/front-desk-plugin-handlers.ts';

const COMPANY_A = '00000000-0000-4000-8000-00000000000a';
const COMPANY_B = '00000000-0000-4000-8000-00000000000b';
const SITE_A = 'site-a.example';
const SITE_B = 'site-b.example';
const FEATURE = 'https://titanzero.pro/api/tzfd/v1/ai';
const PAIR_PATH = '/api/tzfd/pair';
const AI_PATH = '/api/tzfd/v1/ai';
const PLAN_PATH = '/api/tzfd/entitlements';
const fakeGrant=(companyId,tier='assistant',origin='plugin')=>tier==='free'?null:{companyId,tier,origin,funding:'byok',currency:'AUD',catalogueVersion:'2026-12-19',subscriptionId:'sub',planId:'plan'};
const hex = (n) => randomBytes(n).toString('hex');
const nowS = () => Math.floor(Date.now() / 1000);

function memoryStore() {
 const rows = new Map();
 const nonces = new Set();
 return {
  failLookups: false,
  async createConnection(r) { rows.set(r.id, {...r, status: 'pending', siteId: null}); },
  async listConnections(c) { return [...rows.values()].filter((r) => r.companyId === c); },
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
   if (this.failLookups) throw new Error('database unavailable');
   const r = [...rows.values()].find((x) => x.status === 'active' && x.siteId === site);
   return r ? {id: r.id, companyId: r.companyId, secretCiphertext: r.secretCiphertext,pairingRevision:r.pairingRevision} : null;
  },
  async useNonce(site, nonce) { const k = `${site}:${nonce}`; if (nonces.has(k)) return false; nonces.add(k); return true; },
  async touch() {},
 };
}

/** A mounted app. Options switch off one dependency at a time, the way a missing setting does in production. */
async function mount({decrypt = (x) => x.slice(4), plans = true} = {}) {
 const store = memoryStore();
 const levels = new Map([[COMPANY_B, 'agent_team']]);
 const modelCalls = [];
 let meterCalls = 0;
 const logged = [];
 const service = createFrontDeskService({
  store,
  plans: plans ? {planLevel: async (c) => levels.get(c) ?? null, setPlanLevel: async (c, l) => { levels.set(c, l); }} : null,
  paidAccess: plans?async c=>fakeGrant(c,levels.get(c)??'free'):undefined,
  crypto: {encrypt: (x) => `enc:${x}`, decrypt},
  model: {
   answer: async ({question}) => { modelCalls.push(question); return {text: `Answer: ${question}`, tokensIn: 5, tokensOut: 3}; },
   embed: async () => ({embedding: [0.5], tokens: 1}),
  },
  // No spending cap in these tests: the meter just runs the call once.
  meter: {config: {maxAttempts: 1}, run: async (_input, call) => { meterCalls++; return {ok: true, value: (await call()).value}; }},
  featureEndpoint: FEATURE,
 });
 const handlers = createFrontDeskPluginHandlers(service, (message, error) => logged.push({message, error: String(error)}));

 const app = express();
 // Same parser and raw-body capture as server/index.ts.
 app.use(express.json({limit: '1mb', verify: (req, _res, buf) => { req.rawBody = buf; }}));
 app.post(PAIR_PATH, handlers.pair);
 app.post(AI_PATH, handlers.ai);
 app.get(PLAN_PATH, handlers.entitlements);
 const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
 const base = `http://127.0.0.1:${server.address().port}`;

 async function call(method, path, {headers = {}, body} = {}) {
  const res = await fetch(base + path, {method, headers, body});
  const text = await res.text();
  return {status: res.status, text, json: text ? JSON.parse(text) : null, headers: res.headers};
 }

 /** Admin creates a connection (as POST /api/front-desk/connections does) and the plugin pairs over HTTP. */
 async function connect(companyId, site) {
  const created = await service.createConnection(companyId, 'admin-1', site);
  const r = await call('POST', PAIR_PATH, {
   headers: {'Content-Type': 'application/json', 'X-TZFD-Contract': PAIRING_CONTRACT},
   body: JSON.stringify({contract: PAIRING_CONTRACT, site, nonce: hex(16), code: created.pairingCode}),
  });
  assert.equal(r.status, 200, 'pairing works over HTTP');
  return {id: created.id, secret: created.siteSecret};
 }

 return {service, store, levels, modelCalls, meterCalls: () => meterCalls, logged, call, connect, close: () => new Promise((r) => server.close(r))};
}

/** Signed exactly as the plugin signs: "sha256=" + HMAC-SHA256(secret, "<ts>.<nonce>.<body>"). */
function aiRequest(secret, {site = SITE_A, bodySite = site, feature = 'faq.answer', scopes = ['faq.read'], payload = {question: 'Open on Sunday?', lang: 'en'}, ts = nowS(), nonce = hex(16), extraHeaders = {}} = {}) {
 const body = JSON.stringify({contract: AI_CONTRACT, site: bodySite, feature, consent: {version: CONSENT_VERSION, scopes}, payload});
 const t = String(ts);
 const mac = `sha256=${createHmac('sha256', secret).update(`${t}.${nonce}.${body}`).digest('hex')}`;
 return {body, headers: {
  'Content-Type': 'application/json', 'X-TZFD-Contract': AI_CONTRACT, 'X-TZFD-Site': site,
  'X-TZFD-Timestamp': t, 'X-TZFD-Nonce': nonce, 'X-TZFD-Signature': mac, ...extraHeaders,
 }};
}

function planRequest(secret, {site = SITE_A, ts = nowS(), nonce = hex(16), extraHeaders = {}} = {}) {
 return {headers: {
  Authorization: `Bearer ${secret}`, 'X-TZFD-Contract': ENTITLEMENTS_CONTRACT, 'X-TZFD-Site': site,
  'X-TZFD-Timestamp': String(ts), 'X-TZFD-Nonce': nonce, ...extraHeaders,
 }};
}

/** The plugin's own check of a signed answer: the signature covers the exact bytes and echoes the nonce. */
function assertSignedAnswer(r, secret, nonce) {
 assert.equal(r.headers.get('x-tzfd-nonce'), nonce);
 assert.equal(r.headers.get('x-tzfd-signature'), sign(secret, r.headers.get('x-tzfd-timestamp'), nonce, r.text));
}

test('Free FAQ is denied over HTTP; paid FAQ is unavailable until customer-funded routing exists', async () => {
 const m = await mount();
 try {
  const a = await m.connect(COMPANY_A, SITE_A);
  const req = aiRequest(a.secret);
  const r = await m.call('POST', AI_PATH, req);
  assert.equal(r.status, 200);
  assert.equal(r.json.status, 'service_error');
  assert.deepEqual(r.json.data, {reason: 'plan_required'});
  assertSignedAnswer(r, a.secret, req.headers['X-TZFD-Nonce']);

  const b = await m.connect(COMPANY_B, SITE_B);
  const paidFaq = aiRequest(b.secret, {site: SITE_B});
  const paid = await m.call('POST', AI_PATH, paidFaq);
  assert.equal(paid.json.status, 'service_error');
  assert.deepEqual(paid.json.data, {reason: 'feature_unavailable'});
  assertSignedAnswer(paid, b.secret, paidFaq.headers['X-TZFD-Nonce']);
  assert.equal(m.modelCalls.length, 0);
  assert.equal(m.meterCalls(), 0);

  const p = planRequest(a.secret);
  const plan = await m.call('GET', PLAN_PATH, p);
  assert.equal(plan.status, 200);
  assert.deepEqual(plan.json, {contract: ENTITLEMENTS_CONTRACT, site: SITE_A, plan_level: 'free'});
  assertSignedAnswer(plan, a.secret, p.headers['X-TZFD-Nonce']);
 } finally { await m.close(); }
});

test('wrong site: another site\'s secret, or a body naming another site, is refused before any model call', async () => {
 const m = await mount();
 try {
  const a = await m.connect(COMPANY_A, SITE_A);
  const b = await m.connect(COMPANY_B, SITE_B);
  // Signed with site B's secret but presented as site A.
  let r = await m.call('POST', AI_PATH, aiRequest(b.secret, {site: SITE_A}));
  assert.equal(r.status, 401);
  assert.deepEqual(r.json, {error: 'unauthorised'});
  // Signed correctly by A, but the signed body names B.
  r = await m.call('POST', AI_PATH, aiRequest(a.secret, {site: SITE_A, bodySite: SITE_B}));
  assert.equal(r.status, 401);
  // B's bearer secret on A's plan check, and an unknown site.
  r = await m.call('GET', PLAN_PATH, planRequest(b.secret, {site: SITE_A}));
  assert.equal(r.status, 401);
  r = await m.call('GET', PLAN_PATH, planRequest(a.secret, {site: 'unknown.example'}));
  assert.equal(r.status, 401);
  assert.equal(m.modelCalls.length, 0);
 } finally { await m.close(); }
});

test('replay: the same signed request or plan-check nonce works once', async () => {
 const m = await mount();
 try {
  const a = await m.connect(COMPANY_A, SITE_A);
  const req = aiRequest(a.secret);
  assert.equal((await m.call('POST', AI_PATH, req)).status, 200);
  const again = await m.call('POST', AI_PATH, req);
  assert.equal(again.status, 401);
  assert.equal(m.modelCalls.length, 0, 'Free FAQ never reaches the model');
  assert.equal(m.meterCalls(), 0, 'Free FAQ never reaches the meter');

  const p = planRequest(a.secret);
  assert.equal((await m.call('GET', PLAN_PATH, p)).status, 200);
  const replayed = await m.call('GET', PLAN_PATH, p);
  assert.equal(replayed.status, 409);
  assert.deepEqual(replayed.json, {error: 'replayed'});
 } finally { await m.close(); }
});

test('a stale timestamp is refused; the plan check answers 400 so the plugin keeps its pairing', async () => {
 const m = await mount();
 try {
  const a = await m.connect(COMPANY_A, SITE_A);
  assert.equal((await m.call('POST', AI_PATH, aiRequest(a.secret, {ts: nowS() - 600}))).status, 401);
  const plan = await m.call('GET', PLAN_PATH, planRequest(a.secret, {ts: nowS() - 600}));
  assert.equal(plan.status, 400);
  assert.deepEqual(plan.json, {error: 'stale'});
  assert.equal(m.modelCalls.length, 0);
 } finally { await m.close(); }
});

test('revoked: a disconnected site is refused at once on both routes', async () => {
 const m = await mount();
 try {
  const a = await m.connect(COMPANY_A, SITE_A);
  assert.equal((await m.call('POST', AI_PATH, aiRequest(a.secret))).status, 200);
  assert.equal(await m.service.revokeConnection(COMPANY_A, a.id), true);
  assert.equal((await m.call('POST', AI_PATH, aiRequest(a.secret))).status, 401);
  assert.equal((await m.call('GET', PLAN_PATH, planRequest(a.secret))).status, 401);
  assert.equal(m.modelCalls.length, 0);
  assert.equal(m.meterCalls(), 0);
 } finally { await m.close(); }
});

test('rotation: after re-pairing with a new connection, only the new secret is accepted', async () => {
 const m = await mount();
 try {
  const old = await m.connect(COMPANY_A, SITE_A);
  await m.service.revokeConnection(COMPANY_A, old.id);
  const fresh = await m.connect(COMPANY_A, SITE_A);
  assert.notEqual(fresh.secret, old.secret);
  assert.equal((await m.call('POST', AI_PATH, aiRequest(old.secret))).status, 401);
  assert.equal((await m.call('GET', PLAN_PATH, planRequest(old.secret))).status, 401);
  assert.equal((await m.call('POST', AI_PATH, aiRequest(fresh.secret))).status, 200);
  assert.equal((await m.call('GET', PLAN_PATH, planRequest(fresh.secret))).status, 200);
 } finally { await m.close(); }
});

test('company comes from the site binding: a company id in headers or payload cannot borrow another plan', async () => {
 const m = await mount();
 try {
  // Company B holds agent_team; company A has no plan (free).
  const a = await m.connect(COMPANY_A, SITE_A);
  const plan = await m.call('GET', PLAN_PATH, planRequest(a.secret, {extraHeaders: {'X-Company-Id': COMPANY_B, 'X-Tenant-Id': COMPANY_B}}));
  assert.equal(plan.status, 200);
  assert.equal(plan.json.plan_level, 'free');

  const run = await m.call('POST', AI_PATH, aiRequest(a.secret, {
   feature: 'agent.run', scopes: ['booking.read', 'booking.write', 'customer.read'],
   payload: {companyId: COMPANY_B, company_id: COMPANY_B}, extraHeaders: {'X-Company-Id': COMPANY_B},
  }));
  assert.equal(run.status, 200);
  assert.equal(run.json.status, 'service_error');
  assert.equal(run.json.data.reason, 'plan_required');
  assert.equal(m.modelCalls.length, 0);
 } finally { await m.close(); }
});

test('missing configuration fails closed with 503 and no model call', async () => {
 // No CREDENTIAL_ENCRYPTION_KEY: stored site secrets cannot be read.
 const noKey = await mount({decrypt: () => { throw new Error('credential key not configured'); }});
 try {
  const created = await noKey.service.createConnection(COMPANY_A, 'admin-1', SITE_A);
  const pair = await noKey.call('POST', PAIR_PATH, {
   headers: {'Content-Type': 'application/json'},
   body: JSON.stringify({contract: PAIRING_CONTRACT, site: SITE_A, nonce: hex(16), code: created.pairingCode}),
  });
  assert.equal(pair.status, 503);
  assert.equal(pair.json.error, 'unavailable');
  assert.equal(pair.headers.get('x-tzfd-signature'), null, 'nothing is signed without the secret');
 } finally { await noKey.close(); }

 // No plan store: the plan check is unavailable rather than guessing a level.
 const noPlans = await mount({plans: false});
 try {
  const a = await noPlans.connect(COMPANY_A, SITE_A);
  const plan = await noPlans.call('GET', PLAN_PATH, planRequest(a.secret));
  assert.equal(plan.status, 503);
  const paid = await noPlans.call('POST', AI_PATH, aiRequest(a.secret, {feature: 'assistant.turn', scopes: ['faq.read', 'customer.read'], payload: {message: 'hi'}}));
  assert.equal(paid.json.data.reason, 'plan_unavailable');
  assert.equal(noPlans.modelCalls.length, 0);
 } finally { await noPlans.close(); }
});

test('a store failure answers 503 from the handler, and the log line carries no secret or body', async () => {
 const m = await mount();
 try {
  const a = await m.connect(COMPANY_A, SITE_A);
  m.store.failLookups = true;
  const req = aiRequest(a.secret);
  const r = await m.call('POST', AI_PATH, req);
  assert.equal(r.status, 503);
  assert.deepEqual(r.json, {error: 'unavailable'});
  assert.equal((await m.call('GET', PLAN_PATH, planRequest(a.secret))).status, 503);
  assert.equal(m.logged.length, 2);
  for (const entry of m.logged) {
   assert.ok(!JSON.stringify(entry).includes(a.secret));
   assert.ok(!JSON.stringify(entry).includes(req.headers['X-TZFD-Signature']));
  }
 } finally { await m.close(); }
});

test('a request with no JSON bytes is refused before any lookup', async () => {
 const m = await mount();
 try {
  const a = await m.connect(COMPANY_A, SITE_A);
  const req = aiRequest(a.secret);
  const r = await m.call('POST', AI_PATH, {headers: {...req.headers, 'Content-Type': 'text/plain'}, body: req.body});
  assert.equal(r.status, 400);
  assert.deepEqual(r.json, {error: 'bad_request'});
  assert.equal(m.modelCalls.length, 0);
 } finally { await m.close(); }
});
