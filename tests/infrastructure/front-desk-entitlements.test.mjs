// Front Desk plan check (tzfd-entitlements/1, #471) as the plugin's TZSEM_Central_Entitlements sends it.
// Secrets here are generated at run time; nothing is a real credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createFrontDeskService} from '../../server/infrastructure/front-desk/service.ts';
import {createPostgresFrontDeskPlanStore} from '../../server/infrastructure/front-desk/store-pg.ts';
import {ENTITLEMENTS_CONTRACT, PAIRING_CONTRACT, PLAN_LEVELS, sign} from '../../server/infrastructure/front-desk/contract.ts';

const COMPANY = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const SITE = 'a'.repeat(32);
const SITE_B = 'b'.repeat(32);
const fakeGrant=(companyId,tier='assistant',origin='plugin')=>tier==='free'?null:{companyId,tier,origin,funding:'byok',currency:'AUD',catalogueVersion:'2026-12-19',subscriptionId:'sub',planId:'plan'};
const hex = (n) => randomBytes(n).toString('hex');
const ROOT = new URL('../../', import.meta.url);

function memoryStore() {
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

function memoryPlans(initial = {}) {
 const levels = new Map(Object.entries(initial));
 return {
  levels,
  async planLevel(companyId) { return levels.has(companyId) ? levels.get(companyId) : null; },
  async setPlanLevel(companyId, level) { levels.set(companyId, level); },
 };
}

async function setup({plans = memoryPlans(), now = () => Date.now(), native = new Map(), paidAccess = plans ? async c=>native.get(c)??null : undefined, planDetails} = {}) {
 const store = memoryStore();
 const service = createFrontDeskService({
  store, plans, paidAccess, planDetails,
  crypto: {encrypt: (x) => `enc:${x}`, decrypt: (x) => x.slice(4)},
  model: null, featureEndpoint: 'https://superchargedat.work/api/tzfd/v1/ai', clock: now,
 });
 const pairSite = async (companyId, site) => {
  const c = await service.createConnection(companyId, 'user-1', 'Site');
  const body = JSON.stringify({contract: PAIRING_CONTRACT, site, nonce: hex(16), code: c.pairingCode});
  assert.equal((await service.pair(body, {'X-TZFD-Contract': PAIRING_CONTRACT})).status, 200);
  return c;
 };
 return {store, plans, service, pairSite,native};
}

// The headers TZSEM_Central_Entitlements::refresh() sends.
const ask = (secret, {site = SITE, ts = Math.floor(Date.now() / 1000), nonce = hex(16), contract = ENTITLEMENTS_CONTRACT} = {}) => ({
 Authorization: `Bearer ${secret}`, 'X-TZFD-Contract': contract, 'X-TZFD-Site': site,
 'X-TZFD-Timestamp': String(ts), 'X-TZFD-Nonce': nonce,
});

// The plugin's read_level(): exactly these checks, or the answer is ignored.
function pluginReadLevel(body, site) {
 if (typeof body !== 'string' || body === '' || body.length > 4096) return '';
 const data = JSON.parse(body);
 if (data.contract !== ENTITLEMENTS_CONTRACT || data.site !== site) return '';
 return PLAN_LEVELS.includes(data.plan_level) ? data.plan_level : '';
}

test('a paired site with no stored level is free, and a set level is answered', async () => {
 const s = await setup();
 const c = await s.pairSite(COMPANY, SITE);
 const request = ask(c.siteSecret);
 let r = await s.service.entitlements(request);
 assert.equal(r.headers['X-TZFD-Contract'], ENTITLEMENTS_CONTRACT);
 assert.equal(r.headers['X-TZFD-Nonce'], request['X-TZFD-Nonce']);
 assert.equal(r.headers['X-TZFD-Signature'], sign(c.siteSecret, r.headers['X-TZFD-Timestamp'], request['X-TZFD-Nonce'], r.body));
 assert.equal(r.status, 200);
 assert.equal(r.headers['Cache-Control'], 'no-store');
 assert.equal(pluginReadLevel(r.body, SITE), 'free');
 assert.deepEqual(Object.keys(JSON.parse(r.body)).sort(), ['contract', 'plan_level', 'site']);

 assert.equal(await s.service.setPlanLevel(COMPANY, 'agent_team', 'admin-1'), true);
 r = await s.service.entitlements(ask(c.siteSecret));
 assert.equal(pluginReadLevel(r.body,SITE),'free');
 s.native.set(COMPANY,fakeGrant(COMPANY,'agent_team'));
 assert.equal(pluginReadLevel((await s.service.entitlements(ask(c.siteSecret))).body,SITE),'agent_team');
});

test('managed plugin plans give nothing, app-bought plans reach the plugin, and revoked grants downgrade live', async () => {
 const s = await setup();
 const c = await s.pairSite(COMPANY, SITE);
 for (const tier of ['assistant','agent_team']) {
  s.native.set(COMPANY,{...fakeGrant(COMPANY,tier),funding:'managed'});
  assert.equal(pluginReadLevel((await s.service.entitlements(ask(c.siteSecret))).body,SITE),'free');
  // One plan covers the app and Front Desk (owner decision, 23 December 2026), managed or BYOK.
  s.native.set(COMPANY,fakeGrant(COMPANY,tier,'native'));
  assert.equal(pluginReadLevel((await s.service.entitlements(ask(c.siteSecret))).body,SITE),tier);
  s.native.set(COMPANY,{...fakeGrant(COMPANY,tier,'native'),funding:'managed'});
  assert.equal(pluginReadLevel((await s.service.entitlements(ask(c.siteSecret))).body,SITE),tier);
  s.native.set(COMPANY,fakeGrant(COMPANY,tier));
  assert.equal(pluginReadLevel((await s.service.entitlements(ask(c.siteSecret))).body,SITE),tier);
 }
 s.native.delete(COMPANY);
 assert.equal(pluginReadLevel((await s.service.entitlements(ask(c.siteSecret))).body,SITE),'free');
});

test('each site gets its own company\'s level', async () => {
 const s = await setup({plans: memoryPlans({[COMPANY]: 'assistant'})});
 s.native.set(COMPANY,fakeGrant(COMPANY));
 const a = await s.pairSite(COMPANY, SITE);
 const b = await s.pairSite(OTHER, SITE_B);
 assert.equal(pluginReadLevel((await s.service.entitlements(ask(a.siteSecret))).body, SITE), 'assistant');
 assert.equal(pluginReadLevel((await s.service.entitlements(ask(b.siteSecret, {site: SITE_B}))).body, SITE_B), 'free');
 // Site B's secret does not open site A.
 assert.equal((await s.service.entitlements(ask(b.siteSecret, {site: SITE}))).status, 401);
});

test('401 only for a site or secret that is not accepted, which ends the pairing in the plugin', async () => {
 const s = await setup();
 const c = await s.pairSite(COMPANY, SITE);
 assert.equal((await s.service.entitlements(ask(hex(32)))).status, 401, 'wrong secret');
 assert.equal((await s.service.entitlements(ask(c.siteSecret, {site: 'z'.repeat(32)}))).status, 401, 'unknown site');
 const noBearer = ask(c.siteSecret);
 delete noBearer.Authorization;
 assert.equal((await s.service.entitlements(noBearer)).status, 401, 'no bearer');
 assert.equal((await s.service.entitlements({...ask(c.siteSecret), Authorization: `Bearer ${c.siteSecret.toUpperCase()}`})).status, 401, 'not lower-case hex');
 await s.service.revokeConnection(COMPANY, c.id);
 assert.equal((await s.service.entitlements(ask(c.siteSecret))).status, 401, 'revoked');
});

test('clock, nonce and contract faults do not answer 401, so the site keeps its pairing and cached plan', async () => {
 const s = await setup();
 const c = await s.pairSite(COMPANY, SITE);
 const now = Math.floor(Date.now() / 1000);
 assert.equal((await s.service.entitlements(ask(c.siteSecret, {ts: now - 301}))).status, 400, 'stale');
 assert.equal((await s.service.entitlements(ask(c.siteSecret, {ts: now + 301}))).status, 400, 'future');
 assert.equal((await s.service.entitlements(ask(c.siteSecret, {nonce: 'xyz'}))).status, 400, 'bad nonce');
 assert.equal((await s.service.entitlements(ask(c.siteSecret, {contract: 'tzfd-entitlements/2'}))).status, 400, 'contract');
 const nonce = hex(16);
 assert.equal((await s.service.entitlements(ask(c.siteSecret, {nonce}))).status, 200);
 assert.equal((await s.service.entitlements(ask(c.siteSecret, {nonce}))).status, 409, 'replayed');
});

test('no plan store answers 503, and a bad stored value reads as free', async () => {
 const none = await setup({plans: null});
 const c = await none.pairSite(COMPANY, SITE);
 assert.equal((await none.service.entitlements(ask(c.siteSecret))).status, 503);

 const s = await setup({plans: memoryPlans({[COMPANY]: 'enterprise'})});
 const d = await s.pairSite(COMPANY, SITE);
 assert.equal(pluginReadLevel((await s.service.entitlements(ask(d.siteSecret))).body, SITE), 'free');
 assert.equal(await s.service.getPlanLevel(COMPANY), 'free');
});

test('only the three levels can be set', async () => {
 const s = await setup();
 for (const bad of ['', 'pro', 'Agent_Team', null, 1, ['free']]) assert.equal(await s.service.setPlanLevel(COMPANY, bad, 'admin-1'), false);
 assert.equal(s.plans.levels.size, 0);
 for (const level of PLAN_LEVELS) assert.equal(await s.service.setPlanLevel(COMPANY, level, 'admin-1'), true);
 assert.equal(await s.service.getPlanLevel(COMPANY), 'agent_team');
});

test('Postgres plan store reads by company and upserts with parameters only', async () => {
 const calls = [];
 const pool = {async query(text, values) { calls.push({text, values}); return {rows: text.startsWith('SELECT') ? [{plan_level: 'assistant'}] : []}; }};
 const store = createPostgresFrontDeskPlanStore({pool});
 assert.equal(await store.planLevel(COMPANY), 'assistant');
 await store.setPlanLevel(COMPANY, 'free', 'admin-1');
 assert.deepEqual(calls[0].values, [COMPANY]);
 assert.match(calls[1].text, /ON CONFLICT \(company_id\) DO UPDATE/);
 assert.deepEqual(calls[1].values, [COMPANY, 'free', 'admin-1']);
 for (const c of calls) assert.doesNotMatch(c.text, /\$\{|'(free|assistant|agent_team)'/);
});

test('migration 0038 allows only the three levels, is owner-only, and has a down path', () => {
 const up = readFileSync(new URL('migrations/0038_tzfd_company_plans.sql', ROOT), 'utf8');
 const down = readFileSync(new URL('migrations/0038_tzfd_company_plans.down.sql', ROOT), 'utf8');
 assert.match(up, /CHECK \(plan_level IN \('free', 'assistant', 'agent_team'\)\)/);
 assert.match(up, /REVOKE ALL ON tzfd_company_plans FROM PUBLIC/);
 assert.doesNotMatch(up, /GRANT [^;]*tzfd_company_plans/);
 assert.match(down, /DROP TABLE IF EXISTS tzfd_company_plans/);
});

test('the plan routes are mounted: plugin check, and platform-admin read and set', () => {
 const routes = readFileSync(new URL('server/routes/core/front-desk-routes.ts', ROOT), 'utf8');
 assert.match(routes, /app\.get\(TZFD_ENTITLEMENTS_PATH, plansLimiter/);
 assert.match(routes, /app\.get\(`\$\{FRONT_DESK_PLANS_PATH\}\/:companyId`, checkAdminOrTeamMember, requireAdminPermission\("billing", "plans", "read"\)/);
 assert.match(routes, /app\.put\(`\$\{FRONT_DESK_PLANS_PATH\}\/:companyId`, checkAdminOrTeamMember, requireAdminPermission\("billing", "plans", "update"\)/);
});

function deferredDetails() {
 let entered, release;
 const started = new Promise(resolve=>{entered=resolve;});
 const hold = new Promise(resolve=>{release=resolve;});
 return {started, release, read:async (_company, grant)=>{entered();await hold;return {key_mode:grant.funding==='managed'?'managed':'own_key', usage:[], addons:[], usage_period:'2026-12'};}};
}
function assertSignedFree(answer,request,secret) {
 assert.equal(answer.status,200);assert.deepEqual(JSON.parse(answer.body),{contract:ENTITLEMENTS_CONTRACT,site:SITE,plan_level:'free'});
 assert.equal(answer.headers['X-TZFD-Nonce'],request['X-TZFD-Nonce']);
 assert.equal(answer.headers['X-TZFD-Signature'],sign(secret,answer.headers['X-TZFD-Timestamp'],request['X-TZFD-Nonce'],answer.body));
}
function assertRetry(answer) {
 assert.equal(answer.status,503);assert.deepEqual(JSON.parse(answer.body),{error:'unavailable'});assert.equal(answer.headers['X-TZFD-Signature'],undefined);
}

test('confirmed grant removal racing optional details signs fresh Free with no old details; nonce remains spent', async()=>{
 const d=deferredDetails();const s=await setup({planDetails:d.read});const c=await s.pairSite(COMPANY,SITE);
 s.native.set(COMPANY,fakeGrant(COMPANY,'agent_team','native'));
 const request=ask(c.siteSecret);const pending=s.service.entitlements(request);await d.started;
 s.native.delete(COMPANY);d.release();assertSignedFree(await pending,request,c.siteSecret);
 assert.equal((await s.service.entitlements(request)).status,409);
});
for (const [label,change] of [
 ['paid downgrade',g=>({...g,tier:'assistant'})],
 ['funding rotation',g=>({...g,funding:'managed'})],
 ['subscription replacement',g=>({...g,subscriptionId:'new-sub'})],
 ['plan replacement',g=>({...g,planId:'new-plan'})],
]) test(label+' racing awaited details requires fresh signed request, never mixes old details',async()=>{
 const d=deferredDetails();const s=await setup({planDetails:d.read});const c=await s.pairSite(COMPANY,SITE);
 const old=fakeGrant(COMPANY,'agent_team','native');s.native.set(COMPANY,old);
 const request=ask(c.siteSecret);const pending=s.service.entitlements(request);await d.started;
 const updated=change(old);s.native.set(COMPANY,updated);d.release();assertRetry(await pending);
 assert.equal((await s.service.entitlements(request)).status,409);
 const fresh=await s.service.entitlements(ask(c.siteSecret));assert.equal(fresh.status,200);
 assert.equal(JSON.parse(fresh.body).plan_level,updated.tier);assert.equal(JSON.parse(fresh.body).key_mode,updated.funding==='managed'?'managed':'own_key');
});
test('post-details commercial lookup outage never signs stale paid level',async()=>{
 const d=deferredDetails();let access=true;const s=await setup({planDetails:d.read,paidAccess:async()=>{if(!access)throw new Error('synthetic outage');return fakeGrant(COMPANY,'assistant','native');}});const c=await s.pairSite(COMPANY,SITE);
 const request=ask(c.siteSecret);const pending=s.service.entitlements(request);await d.started;access=false;d.release();assertRetry(await pending);
 assert.equal((await s.service.entitlements(request)).status,409);
});
for (const change of ['revoke','rotate']) test('site '+change+' during details denies old binding before sign',async()=>{
 const d=deferredDetails();const s=await setup({planDetails:d.read});const c=await s.pairSite(COMPANY,SITE);s.native.set(COMPANY,fakeGrant(COMPANY,'assistant','native'));
 const request=ask(c.siteSecret);const pending=s.service.entitlements(request);await d.started;
 let newSecret;
 if(change==='revoke')assert.equal(await s.service.revokeConnection(COMPANY,c.id),true);
 else {newSecret=hex(32);const row=s.store.rows.get(c.id);row.secretCiphertext='enc:'+newSecret;row.pairingRevision=String(Number(row.pairingRevision)+1);}
 d.release();const denied=await pending;assert.equal(denied.status,401);assert.equal(denied.headers['X-TZFD-Signature'],undefined);
 if(newSecret){const fresh=await s.service.entitlements(ask(newSecret));assert.equal(fresh.status,200);assert.equal(JSON.parse(fresh.body).plan_level,'assistant');}
});
test('Free-to-paid transition during a slow final lookup is a retry, not stale Free or unverified paid details',async()=>{
 let reads=0,details=0;const s=await setup({planDetails:async()=>{details++;return {};},paidAccess:async()=>++reads===1?null:fakeGrant(COMPANY,'assistant','native')});const c=await s.pairSite(COMPANY,SITE);
 assertRetry(await s.service.entitlements(ask(c.siteSecret)));assert.equal(reads,3);assert.equal(details,0);
});

test('grant revocation during awaited post-details binding recheck is observed before sign',async()=>{
 const d=deferredDetails();const s=await setup({planDetails:d.read});const c=await s.pairSite(COMPANY,SITE);s.native.set(COMPANY,fakeGrant(COMPANY,'assistant','native'));
 const lookup=s.store.findActiveBySite;let bindingReads=0;
 s.store.findActiveBySite=async(site)=>{const row=await lookup(site);if(++bindingReads===2)s.native.delete(COMPANY);return row;};
 const request=ask(c.siteSecret);const pending=s.service.entitlements(request);await d.started;d.release();
 assertSignedFree(await pending,request,c.siteSecret);assert.equal(bindingReads,3);
});
test('site secret/revision rotation during last commercial recheck suppresses old signed reply',async()=>{
 let reads=0,s,c;const paid=fakeGrant(COMPANY,'assistant','native');
 s=await setup({paidAccess:async()=>{if(++reads===3){const row=s.store.rows.get(c.id);row.secretCiphertext='enc:'+hex(32);row.pairingRevision=String(Number(row.pairingRevision)+1);}return paid;}});c=await s.pairSite(COMPANY,SITE);
 const answer=await s.service.entitlements(ask(c.siteSecret));assert.equal(answer.status,401);assert.equal(answer.headers['X-TZFD-Signature'],undefined);assert.equal(reads,3);
});
test('an observed transient paid change cannot be revived when the old grant reappears before sign',async()=>{
 let reads=0;const paid=fakeGrant(COMPANY,'assistant','native');const s=await setup({paidAccess:async()=>++reads===2?{...paid,funding:'managed'}:paid});const c=await s.pairSite(COMPANY,SITE);
 assertRetry(await s.service.entitlements(ask(c.siteSecret)));assert.equal(reads,3);
});
