/** Wire contracts shared with the Titan Zero Front Desk WordPress plugin.
 *
 * central-pairing/1 (plugin: includes/class-tzfd-ai-pairing.php, class-tzfd-central-tenant.php)
 *   The plugin posts {contract, site, nonce, code}. The answer is exactly eight fields signed with the
 *   per-site secret, with the request nonce echoed in X-TZFD-Nonce.
 * tzfd-ai/1 (plugin: includes/class-tzfd-ai-connector.php, docs/AI-SERVICE-CONNECTOR-CONTRACT.md)
 *   Each request is signed: X-TZFD-Signature = "sha256=" + HMAC-SHA256(secret, "<timestamp>.<nonce>.<body>").
 *   Each answer is signed the same way over the exact answer bytes, echoing the request nonce.
 * tzfd-entitlements/1 (plugin: includes/class-tzsem-central-entitlements.php)
 *   GET with Authorization: Bearer <per-site secret>, X-TZFD-Contract, X-TZFD-Site, X-TZFD-Timestamp and
 *   X-TZFD-Nonce. The answer is {contract, site, plan_level}, signed over the raw body and echoed nonce. The plugin ends the pairing on a 401, so 401 is
 *   kept for an unknown site or a secret that is not accepted; a stale timestamp or bad nonce is a 400 and a
 *   replayed nonce a 409, which leave the site's cached plan as it is.
 *
 * Everything here is pure: no database, network or clock of its own.
 */
import {createHash, createHmac, randomBytes, timingSafeEqual} from 'node:crypto';

export const AI_CONTRACT = 'tzfd-ai/1';
/** The plugin renamed its contract with the Scheduling & Enquiries Manager rename (Front Desk #539): same wire format,
 * new name. Both are accepted, and each answer carries the contract name its request used. */
export const AI_CONTRACT_SEM = 'tzsem-ai/1';
export const AI_CONTRACTS: readonly string[] = Object.freeze([AI_CONTRACT, AI_CONTRACT_SEM]);
export const PAIRING_CONTRACT = 'central-pairing/1';
export const ENTITLEMENTS_CONTRACT = 'tzfd-entitlements/1';
export const CONSENT_VERSION = 'tzfd-ai-consent-1';
export const CONSENT_VERSIONS: readonly string[] = Object.freeze([CONSENT_VERSION, 'tzsem-ai-consent-1']);
export const HOSTED_OPERATION = 'hosted.request';
export const SIGNATURE_WINDOW_S = 300;
export const MAX_AI_REQUEST_BYTES = 16384;
export const MAX_AI_RESPONSE_BYTES = 65536;
export const MAX_PAIRING_REQUEST_BYTES = 4096;
/** Pairing assertion lifetime. The plugin accepts 1 to 3600 seconds. */
export const PAIRING_ASSERTION_LIFETIME_S = 3600;
export const PAIRING_CODE_TTL_MS = 24 * 60 * 60 * 1000;

export const SITE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
export const NONCE_PATTERN = /^[0-9a-f]{32}$/;
export const CODE_PATTERN = /^[A-Za-z0-9-]{6,64}$/;
const TIMESTAMP_PATTERN = /^[0-9]{1,11}$/;
/** A per-site secret as generateSiteSecret makes it, and as the plugin sends it in the bearer header. */
export const SITE_SECRET_PATTERN = /^[0-9a-f]{64}$/;

/** Hosted plan levels a Front Desk site can hold. No stored level means free. */
export const PLAN_LEVELS = Object.freeze(['free', 'assistant', 'agent_team'] as const);
export type PlanLevel = (typeof PLAN_LEVELS)[number];
export function isPlanLevel(value: unknown): value is PlanLevel {
 return typeof value === 'string' && (PLAN_LEVELS as readonly string[]).includes(value);
}

/** True when the timestamp is Unix seconds inside the signature window. */
export function freshTimestamp(timestamp: string, nowSeconds: number): boolean {
 return Number.isSafeInteger(nowSeconds) && nowSeconds >= 0 && TIMESTAMP_PATTERN.test(timestamp) && Math.abs(nowSeconds - Number(timestamp)) <= SIGNATURE_WINDOW_S;
}

/** Features the plugin can call, and the consent scopes each one needs (plugin: TZFD_AI_Connector::features()). */
export const FEATURE_SCOPES: Readonly<Record<string, readonly string[]>> = Object.freeze({
 'faq.answer': ['faq.read'],
 'faq.embed_query': ['faq.read'],
 'faq.suggest_batch': ['faq.read'],
 'insight.monthly': ['reports.read'],
 'assistant.turn': ['faq.read', 'customer.read'],
 'agent.run': ['booking.read', 'booking.write', 'customer.read'],
});

export type AiStatus = 'ok' | 'allowance_exhausted' | 'service_error' | 'contract_unsupported';
export type Usage = {tokens_in: number; tokens_out: number; embedding_tokens: number; cache_hit: boolean};
export const NO_USAGE: Usage = Object.freeze({tokens_in: 0, tokens_out: 0, embedding_tokens: 0, cache_hit: false});

export function sign(secret: string, timestamp: string, nonce: string, body: string): string {
 return 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${nonce}.${body}`).digest('hex');
}

export function safeEqualString(a: unknown, b: unknown): boolean {
 if (typeof a !== 'string' || typeof b !== 'string') return false;
 const x = Buffer.from(a);
 const y = Buffer.from(b);
 return x.length === y.length && timingSafeEqual(x, y);
}

/** Per-site secret: 64 hex characters (32 random bytes). The plugin needs at least 32 characters. */
export function generateSiteSecret(random: (n: number) => Buffer = randomBytes): string {
 return random(32).toString('hex');
}

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** Single-use pairing code like TZFD-7KQ2-M9XP-4HRT (about 79 bits). Matches the plugin's /^[A-Za-z0-9-]{6,64}$/. */
export function generatePairingCode(random: (n: number) => Buffer = randomBytes): string {
 const bytes = random(16);
 let chars = '';
 for (let i = 0; i < 16; i++) chars += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
 return `TZFD-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`;
}

/** Codes are compared case-insensitively and stored only as a hash. */
export function pairingCodeHash(code: string): string {
 return createHash('sha256').update(code.trim().toUpperCase()).digest('hex');
}

export function lowerHeaders(headers: Record<string, unknown>): Record<string, string> {
 const out: Record<string, string> = {};
 for (const [name, value] of Object.entries(headers ?? {})) {
  if (typeof value === 'string') out[name.toLowerCase()] = value;
  else if (Array.isArray(value) && typeof value[0] === 'string' && value.length === 1) out[name.toLowerCase()] = value[0];
 }
 return out;
}

/** Response headers for a signed answer. The nonce is the request's nonce, echoed. */
export function signedHeaders(secret: string, nonce: string, body: string, nowSeconds: number, contract: string = AI_CONTRACT): Record<string, string> {
 const timestamp = String(Math.floor(nowSeconds));
 return {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'X-TZFD-Contract': contract,
  'X-TZFD-Timestamp': timestamp,
  'X-TZFD-Nonce': nonce,
  'X-TZFD-Signature': sign(secret, timestamp, nonce, body),
 };
}

export type SignatureCheck = {ok: true; timestamp: string; nonce: string} | {ok: false; reason: 'stale' | 'nonce_invalid' | 'bad_signature'};

/** Checks timestamp window, nonce shape and HMAC over the exact request bytes. */
export function verifyRequestSignature(secret: string, headers: Record<string, string>, rawBody: string, nowSeconds: number): SignatureCheck {
 const timestamp = headers['x-tzfd-timestamp'] ?? '';
 const nonce = headers['x-tzfd-nonce'] ?? '';
 const signature = headers['x-tzfd-signature'] ?? '';
 if (!freshTimestamp(timestamp, nowSeconds)) return {ok: false, reason: 'stale'};
 if (!NONCE_PATTERN.test(nonce)) return {ok: false, reason: 'nonce_invalid'};
 if (!safeEqualString(sign(secret, timestamp, nonce, rawBody), signature)) return {ok: false, reason: 'bad_signature'};
 return {ok: true, timestamp, nonce};
}

/** The eight-field pairing assertion, encoded exactly once so the signature covers these bytes. */
export function pairingAssertionBody(input: {site: string; companyId: string; nonce: string; nowSeconds: number; featureEndpoint: string}): string {
 const issuedAt = Math.floor(input.nowSeconds);
 return JSON.stringify({
  contract: PAIRING_CONTRACT,
  site: input.site,
  company_uuid: input.companyId,
  operations: [HOSTED_OPERATION],
  nonce: input.nonce,
  issued_at: issuedAt,
  expires_at: issuedAt + PAIRING_ASSERTION_LIFETIME_S,
  feature_endpoint: input.featureEndpoint,
 });
}

/** The plan reply. A paid level may carry plan details (plan-details.ts) after the three original keys; older plugins
 * read only those three, and a Free reply never carries details. */
export function entitlementsBody(site: string, level: PlanLevel, details?: Readonly<Record<string, unknown>> | null): string {
 const body: Record<string, unknown> = {contract: ENTITLEMENTS_CONTRACT, site, plan_level: level};
 if (level !== 'free' && details) {
  for (const [key, value] of Object.entries(details)) if (!(key in body)) body[key] = value;
 }
 return JSON.stringify(body);
}

export function aiResponseBody(site: string, status: AiStatus, data: Record<string, unknown> = {}, usage: Usage = NO_USAGE, contract: string = AI_CONTRACT): string {
 return JSON.stringify({contract: AI_CONTRACTS.includes(contract) ? contract : AI_CONTRACT, site, status, data, usage});
}

/** True when every scope the feature needs was granted by the site administrator. */
export function scopesGranted(feature: string, granted: unknown): boolean {
 if (!Object.prototype.hasOwnProperty.call(FEATURE_SCOPES, feature) || !Array.isArray(granted)) return false;
 const needed = FEATURE_SCOPES[feature];
 const set = new Set(granted.filter((s) => typeof s === 'string'));
 return needed.every((s) => set.has(s));
}
