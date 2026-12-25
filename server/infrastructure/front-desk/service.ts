/** Supercharged's side of the Front Desk connection: pairing, the hosted AI endpoint and the admin
 * actions that create a site connection. Framework-free; the Express wiring is in
 * server/routes/core/front-desk-routes.ts and the Postgres store in ./store-pg.ts.
 *
 * Trust rules:
 * - The pairing request is not signed by the plugin. The single-use code (hashed, 24-hour expiry) is the
 *   proof. The answer is signed with the per-site secret that the admin copied into wp-config.php, so a
 *   site without that secret cannot accept the pairing.
 * - An AI request is trusted only after its HMAC, timestamp window and single-use nonce check out,
 *   for an active connection found by site id. Errors before that point are unsigned and say nothing.
 * - Secrets are stored encrypted and shown once, when the connection is created.
 * - Legacy FAQ and embedding routes never call a hosted provider. Free remains local-only; paid model dispatch must
 *   use an explicitly customer-funded path. Monthly insights are deterministic and require a live paid entitlement.
 */
import {randomUUID} from 'node:crypto';
import {summarizeMonthlyInsight} from './monthly-insight.ts';
import {parsePaidCommand, validatePaidResult, validPaidGrantRevision, type PaidCommand, type PaidDispatch, type SitePrincipal} from './paid-command.ts';
import {
 AI_CONTRACT, AI_CONTRACTS, CONSENT_VERSIONS, CODE_PATTERN, ENTITLEMENTS_CONTRACT, FEATURE_SCOPES, MAX_AI_REQUEST_BYTES, MAX_PAIRING_REQUEST_BYTES,
 NONCE_PATTERN, PAIRING_CODE_TTL_MS, PAIRING_CONTRACT, SIGNATURE_WINDOW_S, SITE_PATTERN, NO_USAGE,
 SITE_SECRET_PATTERN, aiResponseBody, entitlementsBody, freshTimestamp, generatePairingCode, generateSiteSecret, isPlanLevel,
 lowerHeaders, pairingAssertionBody, pairingCodeHash, safeEqualString, scopesGranted, signedHeaders, verifyRequestSignature,
 type AiStatus, type PlanLevel, type Usage,
} from './contract.ts';
import type {FreeAiMeter} from './free-ai-budget.ts';
import type { CommercialGrant } from '../../workforce/runtime/commercial-entitlement.ts';
import { sameCommercialGrant } from '../../workforce/runtime/commercial-provider-policy.ts';
import { pluginGrantLevel } from './plugin-commercial-entitlement.ts';
import { validSitePairingRevision } from '../../workforce/runtime/site-model-identity.ts';

export type PendingConnection = {id: string; companyId: string; secretCiphertext: string};
export type ActiveConnection = PendingConnection & {pairingRevision: string};
export type ConnectionSummary = {
 id: string; label: string; status: 'pending' | 'active' | 'revoked'; siteId: string | null;
 createdAt: string; pairedAt: string | null; lastUsedAt: string | null; pairingExpiresAt: string | null;
};
export type ClaimResult = {ok: true; connection: ActiveConnection} | {ok: false; reason: 'unknown_code' | 'site_in_use' | 'site_mismatch' | 'unavailable'};

export interface FrontDeskStore {
 /** Inserts a pending connection unless the company already has maxSites that are not disconnected (counted and
  * inserted under one company lock). False when the limit is reached. */
 createConnection(row: {id: string; companyId: string; label: string; secretCiphertext: string; pairingCodeHash: string; pairingExpiresAt: Date; createdBy: string; maxSites: number}): Promise<boolean | void>;
 listConnections(companyId: string): Promise<ConnectionSummary[]>;
 setPairingCode(companyId: string, id: string, codeHash: string, expiresAt: Date): Promise<boolean>;
 revokeConnection(companyId: string, id: string): Promise<boolean>;
 /** Atomic: prepare the signed answer against a locked live row before consuming code or replacing a site. */
 claimPairing(codeHash: string, siteId: string, prepare: (connection: PendingConnection) => boolean): Promise<ClaimResult>;
 findActiveBySite(siteId: string): Promise<ActiveConnection | null>;
 /** Records a nonce for the site. False when it was already used. */
 useNonce(siteId: string, nonce: string, expiresAt: Date): Promise<boolean>;
 touch(id: string): Promise<void>;
}

export type ModelInfo = {provider: string; chatModel: string; embeddingModel: string; maxOutputTokens: number};

/** Hosted plan level per company (migrations/0038_tzfd_company_plans.sql). Set only by a platform admin. */
export interface FrontDeskPlanStore {
 /** The stored level, or null when the company has none (which reads as free). */
 planLevel(companyId: string): Promise<string | null>;
 setPlanLevel(companyId: string, level: PlanLevel, updatedBy: string): Promise<void>;
}

export interface FrontDeskModel {
 /** Which models run and the output ceiling, so the spending meter can reserve before the call. */
 info?: ModelInfo;
 answer(input: {question: string; lang: string}): Promise<{text: string; tokensIn?: number; tokensOut?: number; modelVersion?: string | null; requestId?: string | null}>;
 embed(text: string): Promise<{embedding: number[]; tokens?: number; modelVersion?: string | null; requestId?: string | null}>;
}

export type Crypto = {encrypt(plain: string): string; decrypt(stored: string): string};
export type HttpAnswer = {status: number; headers: Record<string, string>; body: string};

const json = (status: number, value: unknown): HttpAnswer => ({
 status, headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}, body: JSON.stringify(value),
});

export function createFrontDeskService({store, plans = null, crypto, model, meter, featureEndpoint, clock = Date.now, allowRequest = () => true, paidAccess, paidGrantRevision, paidDispatch, planDetails}: {
 store: FrontDeskStore;
 /** Legacy admin plan projection, not signed paid entitlement authority. */
 plans?: FrontDeskPlanStore | null;
 crypto: Crypto;
 model: FrontDeskModel | null;
 /** The Free AI spending meter (Front Desk #542). Every model call goes through it; without it no model is called. */
 meter: FreeAiMeter | null;
 /** https URL of the AI endpoint, sent to the plugin inside the signed pairing answer. */
 featureEndpoint: string;
 clock?: () => number;
 /** Per-site request budget. False answers allowance_exhausted. */
 allowRequest?: (siteId: string) => boolean;
 /** Current native subscription authority, independent of the legacy product-level projection. */
 paidAccess?: (companyId: string) => Promise<CommercialGrant|null>;
 /** Current persisted generation for the explicit site grant and command, or null. Never infer from a request body or role. */
 paidGrantRevision?: (principal: SitePrincipal, command: PaidCommand) => Promise<string|null>;
 /** Trusted shared-workforce adapter; absent until real site-scoped execution is mounted. */
 paidDispatch?: PaidDispatch;
 /** Paid plan details for the signed plan reply (plan-details.ts). Absent: the reply carries the level only. */
 planDetails?: (companyId: string, grant: CommercialGrant | null) => Promise<Readonly<Record<string, unknown>> | null>;
}) {
 // Retained in the constructor for route compatibility; legacy FAQ/embed have no hosted dispatch.
 void model;
 void meter;
 const nowSeconds = () => Math.floor(clock() / 1000);
 // A valid signature authenticates the original connection, not a replacement
 // which may have been paired while a nonce, plan or provider call was pending.
 async function liveBinding(site: string, original: ActiveConnection): Promise<HttpAnswer | null> {
  try {
   const current = await store.findActiveBySite(site);
   return current && current.id === original.id && current.companyId === original.companyId &&
    current.secretCiphertext === original.secretCiphertext && current.pairingRevision === original.pairingRevision ? null : json(401, {error: 'unauthorised'});
  } catch {
   // A temporary lookup failure is not proof that pairing was revoked.
   return json(503, {error: 'unavailable'});
  }
 }

 return {
  /** Admin: a new WordPress site connection. The secret and code are returned once and never again. */
  /** maxSites is the plan's connected-site limit (siteLimitFor); the route always passes it. */
  async createConnection(companyId: string, createdBy: string, label: unknown, maxSites: number = Number.MAX_SAFE_INTEGER) {
   if (!Number.isSafeInteger(maxSites) || maxSites < 1) return {limitReached: true as const, limit: 0};
   const id = randomUUID();
   const siteSecret = generateSiteSecret();
   const pairingCode = generatePairingCode();
   const pairingExpiresAt = new Date(clock() + PAIRING_CODE_TTL_MS);
   const cleanLabel = typeof label === 'string' ? label.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120) : '';
   const created = await store.createConnection({
    id, companyId, label: cleanLabel, createdBy,
    secretCiphertext: crypto.encrypt(siteSecret),
    pairingCodeHash: pairingCodeHash(pairingCode),
    pairingExpiresAt,
    maxSites,
   });
   if (created === false) return {limitReached: true as const, limit: maxSites};
   return {limitReached: false as const, id, label: cleanLabel, siteSecret, pairingCode, pairingExpiresAt: pairingExpiresAt.toISOString()};
  },

  /** Admin: a fresh single-use code for an existing connection (same secret), for example to re-pair. */
  async newPairingCode(companyId: string, id: string) {
   const pairingCode = generatePairingCode();
   const pairingExpiresAt = new Date(clock() + PAIRING_CODE_TTL_MS);
   const ok = await store.setPairingCode(companyId, id, pairingCodeHash(pairingCode), pairingExpiresAt);
   return ok ? {pairingCode, pairingExpiresAt: pairingExpiresAt.toISOString()} : null;
  },

  listConnections: (companyId: string) => store.listConnections(companyId),
  revokeConnection: (companyId: string, id: string) => store.revokeConnection(companyId, id),

  /** POST pairing endpoint (central-pairing/1). */
  async pair(rawBody: string, headers: Record<string, unknown>): Promise<HttpAnswer> {
   if (typeof rawBody !== 'string' || rawBody === '' || Buffer.byteLength(rawBody) > MAX_PAIRING_REQUEST_BYTES) return json(400, {error: 'bad_request'});
   const h = lowerHeaders(headers);
   if (h['x-tzfd-contract'] !== undefined && h['x-tzfd-contract'] !== PAIRING_CONTRACT) return json(400, {error: 'contract_unsupported'});
   let req: Record<string, unknown>;
   try {
    const parsed = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return json(400, {error: 'bad_request'});
    req = parsed as Record<string, unknown>;
   } catch {
    return json(400, {error: 'bad_request'});
   }
   if (req.contract !== PAIRING_CONTRACT) return json(400, {error: 'contract_unsupported'});
   const {site, nonce, code} = req;
   if (typeof site !== 'string' || !SITE_PATTERN.test(site) || typeof nonce !== 'string' || !NONCE_PATTERN.test(nonce) ||
    typeof code !== 'string' || !CODE_PATTERN.test(code)) return json(400, {error: 'bad_request'});

   // The store invokes this synchronously under the same row locks, before
   // changing either the code or an existing site's active connection. A missing
   // key, corrupt ciphertext or malformed decrypted secret must not burn a
   // one-time code or disconnect a working pairing.
   let answer: HttpAnswer | null = null;
   const claim = await store.claimPairing(pairingCodeHash(code), site, (connection) => {
    try {
     const secret = crypto.decrypt(connection.secretCiphertext);
     if (!SITE_SECRET_PATTERN.test(secret)) return false;
     const now = nowSeconds();
     const body = pairingAssertionBody({site, companyId: connection.companyId, nonce, nowSeconds: now, featureEndpoint});
     const signed = signedHeaders(secret, nonce, body, now);
     signed['X-TZFD-Contract'] = PAIRING_CONTRACT;
     answer = {status: 200, headers: signed, body};
     return true;
    } catch {
     // Credential material and raw crypto errors never enter the response/log.
     return false;
    }
   });
   if (claim.ok === false) {
    if (claim.reason === 'unknown_code') return json(404, {error: 'invalid_code'});
    if (claim.reason === 'unavailable') return json(503, {error: 'unavailable'});
    return json(409, {error: claim.reason});
   }
   // The transaction committed the prepared answer, with no second decrypt or
   // fallible response construction after code consumption.
   return answer ?? json(503, {error: 'unavailable'});
  },

  /** GET plan check (tzfd-entitlements/1). Verify bearer/nonce and sign the unchanged v1 response body. */
  async entitlements(headers: Record<string, unknown>): Promise<HttpAnswer> {
   const h = lowerHeaders(headers);
   if (h['x-tzfd-contract'] !== ENTITLEMENTS_CONTRACT) return json(400, {error: 'contract_unsupported'});
   const site = h['x-tzfd-site'] ?? '';
   const bearer = /^Bearer ([0-9a-f]{64})$/.exec(h['authorization'] ?? '');
   if (!SITE_PATTERN.test(site) || !bearer) return json(401, {error: 'unauthorised'});
   const connection = await store.findActiveBySite(site);
   if (!connection || !validSitePairingRevision(connection.pairingRevision)) return json(401, {error: 'unauthorised'});
   const bound = Object.freeze({...connection});
   let secret: string;
   try {
    secret = crypto.decrypt(bound.secretCiphertext);
   } catch {
    return json(503, {error: 'unavailable'});
   }
   if (!SITE_SECRET_PATTERN.test(secret) || !safeEqualString(secret, bearer[1])) return json(401, {error: 'unauthorised'});
   const now = nowSeconds();
   // 400, not 401: the plugin ends the pairing on a 401, and a clock or nonce fault must not do that.
   if (!freshTimestamp(h['x-tzfd-timestamp'] ?? '', now)) return json(400, {error: 'stale'});
   const nonce = h['x-tzfd-nonce'] ?? '';
   if (!NONCE_PATTERN.test(nonce)) return json(400, {error: 'nonce_invalid'});
   if (!(await store.useNonce(site, nonce, new Date((now + 2 * SIGNATURE_WINDOW_S + 60) * 1000)))) return json(409, {error: 'replayed'});
   if (!paidAccess) return json(503, {error: 'unavailable'});
   let level: PlanLevel;
   let grant: CommercialGrant | null;
   try { grant=await paidAccess(bound.companyId); level=pluginGrantLevel(bound.companyId,grant); }
   catch { return json(503, {error:'unavailable'}); }
   // Paid plan details the plugin shows (#1014): how AI is paid, renewal, add-ons, usage. Best effort: a failure
   // leaves them out and never changes or delays the plan level.
   let details: Readonly<Record<string, unknown>> | null = null;
   // Snapshot the original exact commercial authority before waiting on optional details or activity tracking.
   const originalGrant = grant ? Object.freeze({...grant}) : null;
   if (level !== 'free' && planDetails) details = await planDetails(bound.companyId, originalGrant).catch(() => null);
   await store.touch(bound.id).catch(() => undefined);
   // A cancellation, downgrade, term or funding change may have occurred while details were loading.
   // Never sign a stale paid level or mix one subscription's details with another's capability.
   let currentGrant: CommercialGrant | null;
   let currentLevel: PlanLevel;
   try { currentGrant=await paidAccess(bound.companyId); currentLevel=pluginGrantLevel(bound.companyId,currentGrant); }
   catch { return json(503, {error:'unavailable'}); }
   const observedGrant = currentGrant ? Object.freeze({...currentGrant}) : null;
   const invalid = await liveBinding(site, bound);
   if (invalid) return invalid;
   // The binding lookup itself awaited storage. Sample the commercial grant again after it, and then
   // confirm the exact original binding once more. An observed changed paid grant must not be mixed/revived.
   let finalGrant: CommercialGrant | null;
   let finalLevel: PlanLevel;
   try { finalGrant=await paidAccess(bound.companyId); finalLevel=pluginGrantLevel(bound.companyId,finalGrant); }
   catch { return json(503, {error:'unavailable'}); }
   const finalInvalid = await liveBinding(site, bound);
   if (finalInvalid) return finalInvalid;
   if (finalLevel==='free') { level='free'; details=null; }
   else if (currentLevel!==level || finalLevel!==level || !originalGrant || !observedGrant || !finalGrant ||
    !sameCommercialGrant(originalGrant,observedGrant) || !sameCommercialGrant(originalGrant,finalGrant)) {
    // New/different paid authority needs a fresh nonce and coherent details. A temporary retry is not a site revocation.
    return json(503, {error:'unavailable'});
   }
   // These are independent store samples, not an atomic cross-store transaction or a future admission grant.
   // Hosted dispatch still verifies the live binding and commercial authority before and after execution.
   const body = entitlementsBody(site, level, details);
   return {status: 200, headers: signedHeaders(secret, nonce, body, nowSeconds(), ENTITLEMENTS_CONTRACT), body};
  },

  /** Platform admin: a company's Front Desk plan level. */
  async getPlanLevel(companyId: string): Promise<PlanLevel | null> {
   if (!plans) return null;
   const stored = await plans.planLevel(companyId);
   return isPlanLevel(stored) ? stored : 'free';
  },

  /** Platform admin: set a company's Front Desk plan level. False when the level is not one of the three. */
  async setPlanLevel(companyId: string, level: unknown, updatedBy: string): Promise<boolean> {
   if (!plans || !isPlanLevel(level)) return false;
   await plans.setPlanLevel(companyId, level, updatedBy);
   return true;
  },

  /** POST AI endpoint (tzfd-ai/1). */
  async handleAi(rawBody: unknown, headers: Record<string, unknown>): Promise<HttpAnswer> {
   const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
   if (typeof body !== 'string' || body === '') return json(400, {error: 'bad_request'});
   if (Buffer.byteLength(body) > MAX_AI_REQUEST_BYTES) return json(413, {error: 'too_large'});
   const h = lowerHeaders(headers);
   const site = h['x-tzfd-site'] ?? '';
   if (!SITE_PATTERN.test(site)) return json(401, {error: 'unauthorised'});
   const connection = await store.findActiveBySite(site);
   if (!connection || !validSitePairingRevision(connection.pairingRevision)) return json(401, {error: 'unauthorised'});
   let secret: string;
   try {
    secret = crypto.decrypt(connection.secretCiphertext);
   } catch {
    return json(503, {error: 'unavailable'});
   }
   const now = nowSeconds();
   const check = verifyRequestSignature(secret, h, body, now);
   if (check.ok === false) return json(401, {error: 'unauthorised'});
   const requestNonce = check.nonce;
   const bound = connection;
   // The nonce is spent only after the signature is good, so a forger cannot burn a real nonce.
   // Future-skewed timestamps remain valid for up to two signature windows after receipt.
   const fresh = await store.useNonce(site, check.nonce, new Date((now + 2 * SIGNATURE_WINDOW_S + 60) * 1000));
   if (!fresh) return json(401, {error: 'unauthorised'});

   const headerContract = h['x-tzfd-contract'] ?? '';
   const contract = AI_CONTRACTS.includes(headerContract) ? headerContract : AI_CONTRACT;
   const answer = (status: AiStatus, data: Record<string, unknown> = {}, usage: Usage = NO_USAGE): HttpAnswer => {
    const out = aiResponseBody(site, status, data, usage, contract);
    return {status: 200, headers: signedHeaders(secret, check.nonce, out, nowSeconds(), contract), body: out};
   };

   if (!AI_CONTRACTS.includes(headerContract)) return answer('contract_unsupported');
   let req: Record<string, unknown>;
   try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return answer('service_error');
    req = parsed as Record<string, unknown>;
   } catch {
    return answer('service_error');
   }
   if (req.contract !== contract) return answer('contract_unsupported');
   // The signed body must name the same site as the header.
   if (req.site !== site) return json(401, {error: 'unauthorised'});
   const consent = req.consent as Record<string, unknown> | undefined;
   const feature = typeof req.feature === 'string' ? req.feature : '';
   if (!consent || !CONSENT_VERSIONS.includes(String(consent.version)) || !Object.prototype.hasOwnProperty.call(FEATURE_SCOPES, feature) || !scopesGranted(feature, consent.scopes))
    return answer('service_error');
   const payload = req.payload && typeof req.payload === 'object' && !Array.isArray(req.payload) ? req.payload as Record<string, unknown> : {};

   await store.touch(connection.id).catch(() => undefined);
   const invalid = await liveBinding(site, bound);
   if (invalid) return invalid;
   // Signed plan level and feature admission come from the live explicit company
   // subscription, not the old platform projection or cached WordPress plan.
   // Free local functionality never obtains a hosted credential.
   const paidFeature=feature==='faq.answer'||feature==='faq.embed_query'||feature==='insight.monthly'||feature==='assistant.turn'||feature==='agent.run';
   let grant:CommercialGrant|null=null;
   if(paidFeature){
    if(!paidAccess)return answer('service_error',{reason:'plan_unavailable'});
    try{grant=await paidAccess(bound.companyId);}
    catch{return answer('service_error',{reason:'plan_unavailable'});}
    const invalidPlanBinding=await liveBinding(site,bound);
    if(invalidPlanBinding)return invalidPlanBinding;
    const level=pluginGrantLevel(bound.companyId,grant);
    if(level==='free'||(feature==='agent.run'&&level!=='agent_team'))return answer('service_error',{reason:'plan_required'});
    // Legacy FAQ/embed remain local-only/unavailable in the hosted path regardless of flags.
    if(feature==='faq.answer'||feature==='faq.embed_query')return answer('service_error',{reason:'feature_unavailable'});
   }
   if (!allowRequest(site)) return answer('allowance_exhausted', {reason: 'rate_limited'});
   if (feature === 'assistant.turn' || feature === 'agent.run') {
    if (!paidDispatch || !paidAccess || !paidGrantRevision || !grant) return answer('service_error', {reason: 'feature_unavailable'});
    const originalGrant=grant;
    const parsed = parsePaidCommand(feature, payload);
    if (!parsed) return answer('service_error', {reason: 'invalid_payload'});
    const command = Object.freeze(parsed);
    const principal: SitePrincipal = Object.freeze({kind:'front_desk_site', companyId:bound.companyId, connectionId:bound.id, siteId:site,pairingRevision:bound.pairingRevision});
    // One native generation for this signed request, not the latest boolean on each check. A revoke/regrant
    // within the same pairing must not re-authorize an in-flight request. No durable replay or WP sync claim.
    let originalRevision: unknown;
    try { originalRevision = await paidGrantRevision(principal, command); }
    catch { return answer('service_error', {reason: 'permission_denied'}); }
    if (!validPaidGrantRevision(principal.pairingRevision, originalRevision)) return answer('service_error', {reason: 'permission_denied'});
    let withdrawn = false;
    const deny = () => { withdrawn = true; return false; };
    const authorize = async (): Promise<boolean> => {
     if (withdrawn) return false;
     try {
      if (await liveBinding(site, bound)) return deny();
      const current = await paidAccess(bound.companyId);
      if (!current || !sameCommercialGrant(originalGrant,current) || pluginGrantLevel(bound.companyId,current)==='free')return deny();
      if ((await paidGrantRevision(principal, command)) !== originalRevision) return deny();
      if (await liveBinding(site, bound)) return deny();
      return !withdrawn;
     } catch { return deny(); }
    };
    if (!(await authorize())) return answer('service_error', {reason: 'permission_denied'});
    try {
     const result = validatePaidResult(command, await paidDispatch({principal, command, authorize}));
     if (!(await authorize())) return answer('service_error', {reason: 'permission_denied'});
     if (!result) return answer('service_error', {reason: 'service_unavailable'});
     if (result.kind==='allowance_exhausted') return answer('allowance_exhausted',{reason:'budget_exhausted'});
     return result.kind === 'draft'
      ? answer('ok', {kind:'draft', text:result.text, run_id:result.runId}, result.usage)
      : answer('ok', {kind:'run', run_id:result.runId, state:result.state, ...(result.summary?{summary:result.summary}:{})}, result.usage);
    } catch { return answer('service_error', {reason: 'service_unavailable'}); }
   }
   // Bounded aggregate reports are deterministic, but admission above still requires a live paid entitlement.
   if (feature === 'insight.monthly') {
    const summary = summarizeMonthlyInsight(payload);
    return summary === null ? answer('service_error', {reason: 'invalid_payload'}) : answer('ok', {summary}, NO_USAGE);
   }
   return answer('service_error', {reason: 'feature_unavailable'});
  },
 };
}
