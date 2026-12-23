// Free hosted AI spending cap (Front Desk #542): meter, ledger, receipts, price table and every route sharing it.
// In-memory store here; the same contract on real PostgreSQL is in tests/postgres/tzfd-free-ai-budget-postgres.test.mjs.
//   node --test --experimental-transform-types tests/infrastructure/front-desk-free-ai-budget.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac, randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createFrontDeskService} from '../../server/infrastructure/front-desk/service.ts';
import {AI_CONTRACT, AI_CONTRACT_SEM, PAIRING_CONTRACT} from '../../server/infrastructure/front-desk/contract.ts';
import {createOpenAiFrontDeskModel, answerMessages, FRONT_DESK_MAX_OUTPUT_TOKENS} from '../../server/infrastructure/front-desk/openai-model.ts';
import {
 buildCostReport, chatInputBound, costMicro, createFreeAiMeter, createMemoryFreeAiBudgetStore, DEFAULT_PRICE_TABLE,
 embeddingInputBound, formatAud, ModelCallError, monthPeriod, parseMicro, readFreeAiConfig, SITE_HARD_CEILING_MICRO,
} from '../../server/infrastructure/front-desk/free-ai-budget.ts';
import {createPostgresFreeAiBudgetStore} from '../../server/infrastructure/front-desk/budget-store-pg.ts';

const COMPANY = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const fakeGrant=(companyId,tier='assistant',origin='plugin')=>tier==='free'?null:{companyId,tier,origin,funding:'byok',currency:'AUD',catalogueVersion:'2026-12-19',subscriptionId:'sub',planId:'plan'};
const hex = (n) => randomBytes(n).toString('hex');
const mini = DEFAULT_PRICE_TABLE.models['gpt-4o-mini'];

// ---------------------------------------------------------------- config, money and periods

test('defaults: off, A$0.30 site, A$1.00 company, A$25.00 global, 1500 requests, no retries', () => {
 const c = readFreeAiConfig({});
 assert.equal(c.enabled, false);
 assert.equal(c.siteCapMicro, 300_000);
 assert.equal(c.companyCapMicro, 1_000_000);
 assert.equal(c.globalCapMicro, 25_000_000);
 assert.equal(c.siteRequestsPerMonth, 1500);
 assert.equal(c.fxPpm, 1_600_000);
 assert.equal(c.maxAttempts, 1);
 assert.deepEqual(c.warnings, []);
});

test('a site cap above the A$1.00 hard ceiling is held at A$1.00; bad values fall back and warn', () => {
 const c = readFreeAiConfig({TZFD_FREE_AI_SITE_CAP_AUD: '5', TZFD_FREE_AI_COMPANY_CAP_AUD: '-1', TZFD_AI_USD_AUD: '99', TZFD_AI_MAX_ATTEMPTS: '9'});
 assert.equal(c.siteCapMicro, SITE_HARD_CEILING_MICRO);
 assert.equal(c.companyCapMicro, 1_000_000);
 assert.equal(c.fxPpm, 1_600_000);
 assert.equal(c.maxAttempts, 1);
 assert.equal(c.warnings.length, 4);
});

test('kill switch: 0 or false turns Free AI off, and anything unexpected also turns it off', () => {
 assert.equal(readFreeAiConfig({TZFD_FREE_AI_ENABLED: '0'}).enabled, false);
 assert.equal(readFreeAiConfig({TZFD_FREE_AI_ENABLED: 'false'}).enabled, false);
 assert.equal(readFreeAiConfig({TZFD_FREE_AI_ENABLED: 'yes please'}).enabled, false);
 assert.equal(readFreeAiConfig({TZFD_FREE_AI_ENABLED: '1'}).enabled, true);
});

test('price table override is checked, and a bad one keeps the built-in table', () => {
 const good = readFreeAiConfig({TZFD_AI_PRICES_JSON: JSON.stringify({version: 'v2', models: {'gpt-4o-mini': {provider: 'openai', inputNanoUsd: 300, outputNanoUsd: 1200}}})});
 assert.equal(good.prices.version, 'v2');
 assert.equal(good.prices.models['gpt-4o-mini'].inputNanoUsd, 300);
 const bad = readFreeAiConfig({TZFD_AI_PRICES_JSON: '{"version":"v3","models":{"x":{"provider":"o","inputNanoUsd":-1,"outputNanoUsd":1}}}'});
 assert.equal(bad.prices.version, DEFAULT_PRICE_TABLE.version);
 assert.equal(bad.warnings.length, 1);
});

test('money is integer micro-AUD and every conversion rounds up', () => {
 assert.equal(parseMicro('0.30'), 300_000);
 assert.equal(parseMicro('1'), 1_000_000);
 assert.equal(parseMicro('1.0000001'), null);
 assert.equal(parseMicro('1e3'), null);
 assert.equal(formatAud(300_000), 'A$0.300000');
 // 1000 input tokens at USD 0.15/M = USD 0.00015 = 150,000 nano-USD; x 1.6 = A$0.00024 = 240 micro-AUD.
 assert.equal(costMicro(mini, {input: 1000, output: 0}, 1_600_000), 240);
 // One input token = 150 nano-USD x 1.6 = 0.24 micro-AUD, rounded up to 1.
 assert.equal(costMicro(mini, {input: 1, output: 0}, 1_600_000), 1);
 // 300 output tokens at USD 0.60/M x 1.6 = 288 micro-AUD.
 assert.equal(costMicro(mini, {input: 0, output: 300}, 1_600_000), 288);
});

test('the month is the calendar month in Melbourne', () => {
 // 30 Nov 2026 13:30 UTC is 1 Dec 2026 00:30 in Melbourne (UTC+11).
 assert.equal(monthPeriod(Date.parse('2026-11-30T13:30:00Z')), '2026-12');
 assert.equal(monthPeriod(Date.parse('2026-11-30T12:59:00Z')), '2026-11');
});

test('the reservation is an upper bound: input counted as bytes, output as max_tokens', () => {
 const msgs = answerMessages('Do you work on weekends? 週末も営業していますか', 'ja');
 const bytes = msgs.reduce((n, m) => n + Buffer.byteLength(m), 0);
 assert.equal(chatInputBound(msgs), bytes + 32);
 assert.equal(embeddingInputBound('héllo'), 6);
 // A full answer at the 2000-character limit still costs well under one cent.
 const worst = costMicro(mini, {input: chatInputBound(answerMessages('週'.repeat(2000), 'en')), output: FRONT_DESK_MAX_OUTPUT_TOKENS}, 1_600_000);
 assert.ok(worst < 10_000, `worst case ${worst} micro-AUD`);
});

// ---------------------------------------------------------------- meter

function meterWith({config = {}, clock = () => Date.now(), isActive} = {}) {
 const store = createMemoryFreeAiBudgetStore({clock, isActive});
 const cfg = {...readFreeAiConfig({TZFD_FREE_AI_ENABLED: '1'}), ...config};
 const warnings = [];
 const meter = createFreeAiMeter({store, config: cfg, clock, onWarning: (m) => warnings.push(m)});
 return {store, meter, cfg, warnings};
}

const call = (site = 's1', companyId = COMPANY, extra = {}) => ({
 siteId: site, companyId, connectionId: `c-${site}`, feature: 'faq.answer', nonce: hex(16), attempt: 1,
 model: 'gpt-4o-mini', inputTokensBound: 1000, outputTokensBound: 300, ...extra,
});
// 1000 in + 300 out = 240 + 288 = 528 micro-AUD reserved per call.
const PER_CALL = 528;
const okUsage = (inputTokens = 400, outputTokens = 100) => async () => ({value: 'ok', usage: {inputTokens, outputTokens, modelVersion: 'gpt-4o-mini-2024-07-18', requestId: 'req_1'}});

test('a call is reserved, then settled at the reported usage with a durable receipt', async () => {
 const {store, meter} = meterWith();
 const r = await meter.run(call(), okUsage());
 assert.equal(r.ok, true);
 // 400 in (96) + 100 out (96) = 192 micro-AUD.
 assert.equal(r.chargedMicro, 192);
 const [rec] = store.receipts();
 assert.equal(rec.status, 'settled');
 assert.equal(rec.estimateMicro, PER_CALL);
 assert.equal(rec.settlement.modelVersion, 'gpt-4o-mini-2024-07-18');
 assert.equal(rec.settlement.providerRequestId, 'req_1');
 assert.equal(rec.priceVersion, DEFAULT_PRICE_TABLE.version);
 assert.equal(rec.fxPpm, 1_600_000);
 const site = store.rows().find((x) => x.scope === 'site');
 assert.equal(site.reservedMicro, 0);
 assert.equal(site.spentMicro, 192);
 assert.equal(site.requests, 1);
});

test('concurrent calls can never reserve past the site cap (atomic reservation under load)', async () => {
 // Cap fits exactly 10 calls.
 const {store, meter} = meterWith({config: {siteCapMicro: PER_CALL * 10}});
 let started = 0;
 const results = await Promise.all(Array.from({length: 200}, () => meter.run(call(), async () => {
  started += 1;
  await new Promise((r) => setTimeout(r, Math.random() * 5));
  return {value: 'ok', usage: {inputTokens: 1000, outputTokens: 300}};
 })));
 assert.equal(results.filter((r) => r.ok).length, 10);
 assert.equal(started, 10);
 assert.ok(results.filter((r) => !r.ok).every((r) => r.reason === 'site_cap'));
 const site = store.rows().find((x) => x.scope === 'site');
 assert.ok(site.spentMicro + site.reservedMicro <= PER_CALL * 10);
});

test('company and global caps hold across sites and companies', async () => {
 const {meter} = meterWith({config: {siteCapMicro: 1_000_000, companyCapMicro: PER_CALL * 3, globalCapMicro: PER_CALL * 5}});
 const a = await Promise.all(['a', 'b', 'c', 'd'].map((s) => meter.run(call(s), okUsage(1000, 300))));
 assert.deepEqual(a.map((r) => r.ok || r.reason).sort(), [true, true, true, 'company_cap'].sort());
 const b = await Promise.all(['e', 'f', 'g'].map((s) => meter.run(call(s, OTHER), okUsage(1000, 300))));
 assert.deepEqual(b.map((r) => r.ok || r.reason).sort(), [true, true, 'global_cap'].sort());
});

test('the monthly request count per site is a cap of its own', async () => {
 const {meter} = meterWith({config: {siteRequestsPerMonth: 2}});
 assert.equal((await meter.run(call(), okUsage())).ok, true);
 assert.equal((await meter.run(call(), okUsage())).ok, true);
 assert.deepEqual(await meter.run(call(), okUsage()), {ok: false, reason: 'site_requests'});
});

test('kill switch: config off or the database pause refuses before any call', async () => {
 let calls = 0;
 const off = meterWith({config: {enabled: false}});
 assert.deepEqual(await off.meter.run(call(), async () => { calls += 1; return {value: 1, usage: null}; }), {ok: false, reason: 'paused'});
 const db = meterWith();
 await db.store.setPaused(true, 'operator');
 assert.deepEqual(await db.meter.run(call(), async () => { calls += 1; return {value: 1, usage: null}; }), {ok: false, reason: 'paused'});
 await db.store.setPaused(false, 'operator');
 assert.equal((await db.meter.run(call(), okUsage())).ok, true);
 assert.equal(calls, 0);
});

test('a model with no price is never called', async () => {
 const {meter} = meterWith();
 let calls = 0;
 assert.deepEqual(await meter.run(call('s1', COMPANY, {model: 'gpt-unknown'}), async () => { calls += 1; return {value: 1, usage: null}; }), {ok: false, reason: 'no_price'});
 assert.equal(calls, 0);
});

test('missing usage is charged at the full reservation', async () => {
 const {store, meter} = meterWith();
 const r = await meter.run(call(), async () => ({value: 'ok', usage: null}));
 assert.equal(r.chargedMicro, PER_CALL);
 const [rec] = store.receipts();
 assert.equal(rec.status, 'settled_uncertain');
 assert.equal(rec.settlement.outcome, 'usage_missing');
});

test('timeouts and server errors keep the whole reservation; a provider refusal gives it back', async () => {
 const {store, meter} = meterWith();
 const t = await meter.run(call(), async () => { throw new ModelCallError('timeout', 'unknown', true); });
 assert.equal(t.ok, false);
 assert.equal(t.chargedMicro, PER_CALL);
 const plain = await meter.run(call(), async () => { throw new Error('socket hang up'); });
 assert.equal(plain.chargedMicro, PER_CALL);
 const refused = await meter.run(call(), async () => { throw new ModelCallError('429', 'no', true); });
 assert.equal(refused.chargedMicro, 0);
 const recs = store.receipts();
 assert.deepEqual(recs.map((r) => r.status), ['settled_uncertain', 'settled_uncertain', 'released']);
 const site = store.rows().find((x) => x.scope === 'site');
 assert.equal(site.spentMicro, PER_CALL * 2);
 assert.equal(site.reservedMicro, 0);
});

test('the same signed request is never charged twice (duplicate receipts)', async () => {
 const {store, meter} = meterWith();
 const req = call();
 assert.equal((await meter.run(req, okUsage())).ok, true);
 assert.deepEqual(await meter.run(req, okUsage()), {ok: false, reason: 'duplicate'});
 assert.equal(store.receipts().length, 1);
 // Settling or releasing a receipt twice changes nothing.
 const id = store.receipts()[0].receiptId;
 assert.equal(await store.settle(id, {status: 'settled', actualMicro: 999, tokensIn: 0, tokensOut: 0, embeddingTokens: 0, usageReported: true, modelVersion: null, providerRequestId: null, outcome: 'x'}), false);
 assert.equal(await store.release(id, 'x'), false);
 assert.equal(store.rows().find((x) => x.scope === 'site').spentMicro, 192);
});

test('delayed reconciliation: a reservation left open by a crash is settled at its estimate', async () => {
 let now = Date.parse('2026-12-10T00:00:00Z');
 const {store, meter} = meterWith({clock: () => now});
 const hang = meter.run(call(), () => new Promise(() => {}));
 await new Promise((r) => setImmediate(r));
 assert.equal(store.receipts()[0].status, 'reserved');
 now += 11 * 60 * 1000;
 assert.equal(await meter.sweepStale(true), 1);
 const [rec] = store.receipts();
 assert.equal(rec.status, 'settled_uncertain');
 assert.equal(rec.settlement.outcome, 'stale_reservation');
 assert.equal(store.rows().find((x) => x.scope === 'site').reservedMicro, 0);
 void hang;
});

test('price and currency changes apply to new calls; each receipt keeps the prices it was reserved at', async () => {
 const store = createMemoryFreeAiBudgetStore();
 const first = createFreeAiMeter({store, config: readFreeAiConfig({TZFD_FREE_AI_ENABLED: '1'})});
 await first.run(call(), okUsage(1000, 0));
 const second = createFreeAiMeter({store, config: readFreeAiConfig({
  TZFD_FREE_AI_ENABLED: '1',
  TZFD_AI_USD_AUD: '2.00',
  TZFD_AI_PRICES_JSON: JSON.stringify({version: 'openai-next', models: {'gpt-4o-mini': {provider: 'openai', inputNanoUsd: 300, outputNanoUsd: 1200}}}),
 })});
 const r = await second.run(call(), okUsage(1000, 0));
 // 1000 x 300 nano-USD x 2.0 = 600 micro-AUD.
 assert.equal(r.chargedMicro, 600);
 const recs = store.receipts();
 assert.deepEqual(recs.map((x) => [x.priceVersion, x.inputNanoUsd, x.fxPpm]), [[DEFAULT_PRICE_TABLE.version, 150, 1_600_000], ['openai-next', 300, 2_000_000]]);
});

test('retries are bounded and each attempt is reserved and charged on its own', async () => {
 const {store, meter} = meterWith({config: {maxAttempts: 2}});
 let n = 0;
 const fails = async () => { n += 1; throw new ModelCallError('502', 'unknown', true); };
 const first = await meter.run(call('s1', COMPANY, {attempt: 1}), fails);
 const second = await meter.run(call('s1', COMPANY, {attempt: 2}), fails);
 assert.equal(first.ok || second.ok, false);
 assert.equal(n, 2);
 assert.equal(store.receipts().length, 2);
});

test('a site moved to another company in the same month keeps its spend and is refused, not reset', async () => {
 const {meter} = meterWith();
 assert.equal((await meter.run(call('s1', COMPANY), okUsage())).ok, true);
 assert.deepEqual(await meter.run(call('s1', OTHER), okUsage()), {ok: false, reason: 'connection_inactive'});
});

test('a connection revoked while a call is admitted is refused', async () => {
 const {meter} = meterWith({isActive: () => false});
 assert.deepEqual(await meter.run(call(), okUsage()), {ok: false, reason: 'connection_inactive'});
});

// ---------------------------------------------------------------- the AI endpoint: every route shares one meter

const phpSign = (secret, ts, nonce, body) => `sha256=${createHmac('sha256', secret).update(`${ts}.${nonce}.${body}`).digest('hex')}`;

function connStore() {
 const rows = new Map();
 const nonces = new Set();
 return {
  rows,
  async createConnection(r) { rows.set(r.id, {...r, status: 'pending', siteId: null}); },
  async listConnections() { return []; },
  async setPairingCode() { return false; },
  async revokeConnection(c, id) { const r = rows.get(id); if (!r || r.companyId !== c) return false; r.status = 'revoked'; return true; },
  async claimPairing(h, site, prepare) {
   const r = [...rows.values()].find((x) => x.pairingCodeHash === h && x.status !== 'revoked');
   if (!r) return {ok: false, reason: 'unknown_code'};
   if (!prepare({id: r.id, companyId: r.companyId, secretCiphertext: r.secretCiphertext})) return {ok: false, reason: 'unavailable'};
   r.status = 'active'; r.siteId = site; r.pairingCodeHash = null; r.pairingRevision=String(Number(r.pairingRevision??1767225600)+1);
   return {ok: true, connection: {id: r.id, companyId: r.companyId, secretCiphertext: r.secretCiphertext,pairingRevision:r.pairingRevision}};
  },
  async findActiveBySite(site) {
   const r = [...rows.values()].find((x) => x.status === 'active' && x.siteId === site);
   return r ? {id: r.id, companyId: r.companyId, secretCiphertext: r.secretCiphertext,pairingRevision:r.pairingRevision} : null;
  },
  async useNonce(site, n) { const k = `${site}:${n}`; if (nonces.has(k)) return false; nonces.add(k); return true; },
  async touch() {},
 };
}

async function endpoint({config = {}, model, planLevel, paidAccess} = {}) {
 const store = connStore();
 const budget = createMemoryFreeAiBudgetStore({isActive: (id, site, company) => {
  const r = store.rows.get(id);
  return Boolean(r && r.status === 'active' && r.siteId === site && r.companyId === company);
 }});
 const calls = {answer: 0, embed: 0};
 let meterCalls = 0;
 const ledgerMeter = createFreeAiMeter({store: budget, config: {...readFreeAiConfig({}), ...config}});
 const service = createFrontDeskService({
  store,
  plans: planLevel ? {planLevel} : null,
  paidAccess,
  crypto: {encrypt: (x) => `enc:${x}`, decrypt: (x) => x.slice(4)},
  model: model ?? {
   info: {provider: 'openai', chatModel: 'gpt-4o-mini', embeddingModel: 'text-embedding-3-small', maxOutputTokens: 300},
   answer: async () => { calls.answer += 1; return {text: 'We open at 8.', tokensIn: 300, tokensOut: 20}; },
   embed: async () => { calls.embed += 1; return {embedding: [0.5], tokens: 5}; },
  },
  meter: {config: ledgerMeter.config, async run(...args) { meterCalls++; return ledgerMeter.run(...args); }},
  featureEndpoint: 'https://superchargedat.work/api/tzfd/v1/ai',
 });
 const pairSite = async (site, company = COMPANY) => {
  const c = await service.createConnection(company, 'u', site);
  const r = await service.pair(JSON.stringify({contract: PAIRING_CONTRACT, site, nonce: hex(16), code: c.pairingCode}), {});
  assert.equal(r.status, 200);
  return {secret: c.siteSecret, id: c.id};
 };
 const ask = async (site, secret, {feature = 'faq.answer', payload = {question: 'Open Sunday?', lang: 'en'}, contract = 'tzsem-ai/1', consent = 'tzsem-ai-consent-1', extra = {}} = {}) => {
  const body = JSON.stringify({contract, site, feature, consent: {version: consent, scopes: ['faq.read', 'reports.read', 'customer.read', 'booking.read', 'booking.write']}, payload, ...extra});
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = hex(16);
  const r = await service.handleAi(body, {'X-TZFD-Contract': contract, 'X-TZFD-Site': site, 'X-TZFD-Timestamp': ts, 'X-TZFD-Nonce': nonce, 'X-TZFD-Signature': phpSign(secret, ts, nonce, body)});
  return {...r, json: r.status === 200 ? JSON.parse(r.body) : null, nonce};
 };
 return {service, store, budget, calls, pairSite, ask, meterCalls: () => meterCalls};
}

test('the renamed plugin contract signs a fail-closed Free response', async () => {
 const e = await endpoint({config: {enabled: true}});
 const {secret} = await e.pairSite('site-a');
 const r = await e.ask('site-a', secret);
 assert.equal(r.json.status, 'service_error');
 assert.deepEqual(r.json.data, {reason: 'plan_unavailable'});
 assert.equal(r.json.contract, AI_CONTRACT_SEM);
 assert.equal(r.headers['X-TZFD-Contract'], AI_CONTRACT_SEM);
 assert.equal(r.headers['X-TZFD-Signature'], phpSign(secret, r.headers['X-TZFD-Timestamp'], r.nonce, r.body));
 const old = await e.ask('site-a', secret, {contract: AI_CONTRACT, consent: 'tzfd-ai-consent-1'});
 assert.equal(old.json.contract, AI_CONTRACT);
 assert.equal(old.json.status, 'service_error');
 // A body contract that differs from the header is refused.
 const mixed = await e.ask('site-a', secret, {contract: 'tzsem-ai/1', extra: {contract: AI_CONTRACT}});
 assert.equal(mixed.json.status, 'contract_unsupported');
 assert.equal(e.meterCalls(), 0);
 assert.equal(e.calls.answer + e.calls.embed, 0);
 assert.equal(e.budget.receipts().length, 0);
});

test('Free FAQ, embedding and insight are denied before the enabled meter or provider', async () => {
 const e = await endpoint({
  config: {enabled: true},
  planLevel: async () => 'free',
  paidAccess: async () => null,
 });
 const {secret} = await e.pairSite('site-b');
 for (const [feature, payload] of [
  ['faq.answer', {question: 'Open Sunday?', lang: 'en'}],
  ['faq.embed_query', {text: 'Open Sunday?'}],
  ['insight.monthly', {month: '2026-11', base: 12, rows: []}],
 ]) {
  const r = await e.ask('site-b', secret, {feature, payload});
  assert.equal(r.json.status, 'service_error', feature);
  assert.deepEqual(r.json.data, {reason: 'plan_required'}, feature);
 }
 assert.equal(e.meterCalls(), 0);
 assert.equal(e.calls.answer + e.calls.embed, 0);
 assert.equal(e.budget.receipts().length, 0);
});

test('paid FAQ and embeddings stay unavailable; only entitled deterministic insight is served', async () => {
 const e = await endpoint({
  planLevel: async () => 'assistant',
  paidAccess: async c => fakeGrant(c),
 });
 const {secret} = await e.pairSite('site-c', COMPANY);
 for (const [feature, payload] of [['faq.answer', {question: 'Open Sunday?'}], ['faq.embed_query', {text: 'hours'}]]) {
  const r = await e.ask('site-c', secret, {feature, payload});
  assert.equal(r.json.status, 'service_error');
  assert.deepEqual(r.json.data, {reason: 'feature_unavailable'});
 }
 const insight = await e.ask('site-c', secret, {feature: 'insight.monthly', payload: {month: '2026-11', base: 12, rows: [{section:'Enquiries by source',label:'web',count:5,base:12}]}});
 assert.equal(insight.json.status, 'ok');
 assert.equal(insight.json.data.summary, 'Enquiries by source — web: 5 of 12.');
 assert.equal(e.meterCalls(), 0);
 assert.equal(e.calls.answer + e.calls.embed, 0);
 assert.equal(e.budget.receipts().length, 0);
});

test('unavailable plan and subscription checks fail closed before model or meter use', async () => {
 const planUnavailable = await endpoint({paidAccess: async()=>{throw Error('down');}});
 const {secret} = await planUnavailable.pairSite('site-d');
 const r = await planUnavailable.ask('site-d', secret);
 assert.equal(r.json.status, 'service_error');
 assert.deepEqual(r.json.data, {reason: 'plan_unavailable'});
 assert.equal(planUnavailable.meterCalls(), 0);
 assert.equal(planUnavailable.calls.answer + planUnavailable.calls.embed, 0);
 const accessUnavailable = await endpoint({planLevel: async () => 'assistant', paidAccess: async () => { throw new Error('down'); }});
 const connection = await accessUnavailable.pairSite('site-d');
 const denied = await accessUnavailable.ask('site-d', connection.secret, {feature: 'faq.answer'});
 assert.deepEqual(denied.json.data, {reason: 'plan_unavailable'});
 assert.equal(accessUnavailable.meterCalls(), 0);
 assert.equal(accessUnavailable.calls.answer + accessUnavailable.calls.embed, 0);
});

test('negative cases: revoked pairing, replayed request, wrong site and cross-tenant body are refused unmetered', async () => {
 const e = await endpoint();
 const a = await e.pairSite('site-e', COMPANY);
 const b = await e.pairSite('site-f', OTHER);
 // Signed with site-f's secret but naming site-e.
 assert.equal((await e.ask('site-e', b.secret)).status, 401);
 // Body names another site than the header.
 assert.equal((await e.ask('site-e', a.secret, {extra: {site: 'site-f'}})).status, 401);
 // Revoked.
 await e.service.revokeConnection(COMPANY, a.id);
 assert.equal((await e.ask('site-e', a.secret)).status, 401);
 assert.equal(e.budget.receipts().length, 0);
 assert.equal(e.calls.answer, 0);
});

test('legacy FAQ requests never call a failing injected provider on a paid plan', async () => {
 const e = await endpoint({planLevel: async () => 'assistant', paidAccess: async c => fakeGrant(c), model: {
  answer: async () => { throw new ModelCallError('503', 'unknown', true); },
  embed: async () => { throw new ModelCallError('503', 'unknown', true); },
 }});
 const {secret} = await e.pairSite('site-g');
 const r = await e.ask('site-g', secret);
 assert.equal(r.json.status, 'service_error');
 assert.deepEqual(r.json.data, {reason: 'feature_unavailable'});
 assert.equal(e.meterCalls(), 0);
 assert.equal(e.budget.receipts().length, 0);
});

// ---------------------------------------------------------------- OpenAI model: usage and what a failure may have cost

test('the OpenAI model returns usage, model version and request id, and classifies failures', async () => {
 const respond = (status, body) => async () => new Response(JSON.stringify(body), {status, headers: {'x-request-id': 'req_h'}});
 let model = createOpenAiFrontDeskModel({env: {OPENAI_API_KEY: 'test-only'}, fetchImpl: respond(200, {id: 'chatcmpl-1', model: 'gpt-4o-mini-2024-07-18', choices: [{message: {content: 'Hi'}}], usage: {prompt_tokens: 50, completion_tokens: 5}})});
 assert.deepEqual(model.info, {provider: 'openai', chatModel: 'gpt-4o-mini', embeddingModel: 'text-embedding-3-small', maxOutputTokens: 300});
 const out = await model.answer({question: 'q', lang: 'en'});
 assert.deepEqual([out.tokensIn, out.tokensOut, out.modelVersion, out.requestId], [50, 5, 'gpt-4o-mini-2024-07-18', 'chatcmpl-1']);
 const failure = async (status) => {
  model = createOpenAiFrontDeskModel({env: {OPENAI_API_KEY: 'test-only'}, fetchImpl: respond(status, {})});
  try { await model.answer({question: 'q', lang: 'en'}); } catch (e) { return [e.billed, e.retryable]; }
  return null;
 };
 assert.deepEqual(await failure(429), ['no', true]);
 assert.deepEqual(await failure(400), ['no', false]);
 assert.deepEqual(await failure(500), ['unknown', true]);
 assert.deepEqual(await failure(408), ['unknown', true]);
 model = createOpenAiFrontDeskModel({env: {OPENAI_API_KEY: 'test-only'}, fetchImpl: async () => { throw new DOMException('timed out', 'TimeoutError'); }});
 await assert.rejects(model.embed('x'), (e) => e.billed === 'unknown');
});

test('Front Desk provider refuses redirects, disables chat storage and fails closed on malformed content', async () => {
 const calls = [];
 let body = {id: 'chat-1', model: 'gpt-4o-mini', choices: [{message: {content: {text: 'not a text answer'}}}], usage: {prompt_tokens: 20, completion_tokens: 3}};
 const model = createOpenAiFrontDeskModel({env: {OPENAI_API_KEY: 'test-only'}, fetchImpl: async (url, init) => {
  calls.push({url, redirect: init.redirect, body: JSON.parse(init.body)});
  return new Response(JSON.stringify(body), {status: 200});
 }});
 const invalid = await model.answer({question: 'q', lang: 'en'});
 assert.equal(invalid.text, '');
 assert.equal(invalid.tokensIn, 20);
 assert.equal(invalid.tokensOut, 3);
 assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
 assert.equal(calls[0].redirect, 'error');
 assert.equal(calls[0].body.store, false);
 body = {data: [{embedding: [0.1, '0.2', null]}], usage: {total_tokens: 10}};
 const badVector = await model.embed('q');
 assert.deepEqual(badVector.embedding, []);
 assert.equal(badVector.tokens, 10);
 assert.equal(calls[1].url, 'https://api.openai.com/v1/embeddings');
 assert.equal(calls[1].redirect, 'error');
 body = {data: [{embedding: [0.1, -0.2]}], usage: {total_tokens: 10}};
 assert.deepEqual((await model.embed('q')).embedding, [0.1, -0.2]);
 const refused = createOpenAiFrontDeskModel({env: {OPENAI_API_KEY: 'test-only'}, fetchImpl: async () => { throw new TypeError('redirect refused'); }});
 await assert.rejects(refused.answer({question: 'q', lang: 'en'}), e => e.billed === 'unknown');
});

// ---------------------------------------------------------------- cost report and the Postgres store's SQL

test('all-in cost report: model and other costs apart, measured site count, sensitivity rows', () => {
 const r = buildCostReport('2026-12', 3_000_000, {
  infrastructureAud: {compute: '20.00', database: '10.00', storage: '1.00', logging: '2.00', bandwidth: '0.50', support: '0'},
  variableAud: {payment_fx: '0.40'},
  providerInvoiceAud: '2.95',
  activeSites: 100,
 });
 assert.equal(r.modelPerSiteMicro, 30_000);
 assert.equal(r.nonModelPerSiteMicro, 339_000);
 assert.equal(r.allInPerSiteMicro, 369_000);
 assert.equal(r.meetsTarget, true);
 assert.equal(r.meetsCeiling, true);
 assert.deepEqual(r.sensitivity.map((x) => x.activeSites), [50, 100, 200, 500]);
 assert.equal(r.sensitivity[0].allInPerSiteMicro, 738_000);
 assert.equal(r.providerInvoiceMicro, 2_950_000);
 assert.throws(() => buildCostReport('2026-12', 0, {infrastructureAud: {}, activeSites: 0}));
});

test('Postgres store: reserve locks ledger rows in one order inside one transaction and checks the connection', async () => {
 const calls = [];
 const client = {
  async query(text, values) {
   calls.push(text.replace(/\s+/g, ' ').trim());
   if (/FROM tzfd_site_connections/.test(text)) return {rows: [{}]};
   if (/FROM tzfd_ai_budget_ledger/.test(text) && /FOR UPDATE/.test(text)) {
    return {rows: [
     {scope: 'company', company_id: COMPANY, reserved_micro: '0', spent_micro: '0', requests: 0},
     {scope: 'global', company_id: null, reserved_micro: '0', spent_micro: '0', requests: 0},
     {scope: 'site', company_id: COMPANY, reserved_micro: '0', spent_micro: '0', requests: 0},
    ]};
   }
   if (/INSERT INTO tzfd_ai_usage_receipts/.test(text)) return {rows: [{id: values[0]}]};
   return {rows: []};
  },
  release() {},
 };
 const pool = {query: client.query, connect: async () => client};
 const store = createPostgresFreeAiBudgetStore({pool, inTenant: async () => { throw new Error('not used'); }});
 const r = await store.reserve({
  receiptId: '11111111-1111-4111-8111-111111111111', idempotencyKey: 's:n:1', period: '2026-12', siteId: 's', companyId: COMPANY,
  connectionId: '22222222-2222-4222-8222-222222222222', feature: 'faq.answer', purpose: 'interactive', provider: 'openai', model: 'gpt-4o-mini',
  priceVersion: 'v', inputNanoUsd: 150, outputNanoUsd: 600, fxPpm: 1_600_000, attempt: 1, estimateMicro: 500, estimateInputTokens: 1, estimateOutputTokens: 1,
 }, {siteMicro: 1000, companyMicro: 1000, globalMicro: 1000, siteRequests: 10});
 assert.deepEqual(r, {ok: true});
 assert.equal(calls[0], 'BEGIN');
 assert.match(calls[1], /FROM tzfd_site_connections .* status = 'active' FOR SHARE/);
 assert.ok(calls.some((c) => /ORDER BY scope, scope_id FOR UPDATE/.test(c)));
 assert.equal(calls.at(-1), 'COMMIT');
});

test('migration 0041: ledger, receipts and kill switch, owner only except a tenant read of ledger rows', () => {
 const sql = readFileSync(new URL('../../migrations/0041_tzfd_free_ai_budget.sql', import.meta.url), 'utf8');
 assert.match(sql, /idempotency_key\s+varchar\(140\) NOT NULL UNIQUE/);
 assert.match(sql, /CHECK \(reserved_micro >= 0\)/);
 assert.match(sql, /CREATE POLICY tzfd_ai_budget_ledger_tenant_read ON tzfd_ai_budget_ledger\s+FOR SELECT TO desk_app/);
 assert.doesNotMatch(sql, /GRANT [A-Z, ]+ ON tzfd_ai_usage_receipts TO desk_app/);
 const runner = readFileSync(new URL('../../scripts/run-safe-migration.mjs', import.meta.url), 'utf8');
 assert.match(runner, /0041_tzfd_free_ai_budget\.sql/);
});
