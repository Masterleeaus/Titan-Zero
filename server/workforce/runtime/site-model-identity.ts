/** Stable idempotency and audit identity for a verified Front Desk site request.
 * UUID is derived server-side; no raw prompt or secret is stored in the run audit.
 */
import { createHash } from 'node:crypto';
export type SiteModelIdentity = Readonly<{connectionId:string;requestId:string;pairingRevision:string}>;
export const SITE_DRAFT_ROLE='front-desk-assistant-draft';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const validSitePairingRevision=(value:unknown):value is string=>typeof value==="string"&&/^\d{1,16}(?:\.\d{1,6})?$/.test(value);
function stableSiteRunId(companyId:string,identity:SiteModelIdentity,domain:string):string|null {
 if(typeof companyId!=='string'||!UUID.test(companyId)||!identity||typeof identity.connectionId!=='string'||!UUID.test(identity.connectionId)||typeof identity.requestId!=='string'||!UUID.test(identity.requestId)||!validSitePairingRevision(identity.pairingRevision))return null;
 const bytes=createHash('sha256').update(JSON.stringify([domain,companyId.toLowerCase(),identity.connectionId.toLowerCase(),identity.pairingRevision,identity.requestId.toLowerCase()])).digest().subarray(0,16);
 bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;
 const hex=bytes.toString('hex');
 return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}

export function siteModelRunId(companyId:string,identity:SiteModelIdentity):string|null {
 return stableSiteRunId(companyId,identity,'front-desk-assistant/2');
}
export function siteReviewRunId(companyId:string,identity:SiteModelIdentity):string|null {
 return stableSiteRunId(companyId,identity,'front-desk-team-review/2');
}
