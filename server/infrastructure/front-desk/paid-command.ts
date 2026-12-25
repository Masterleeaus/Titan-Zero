/** Signed Front Desk paid commands. A site is a service principal, never a human actor.
 * No arbitrary tools, tenant identifiers, customer records or client-chosen authority.
 * The shared workforce adapter must persist the site/run binding and recheck authorize()
 * before provider dispatch, approval or any protected effect. Start must be idempotent
 * by (companyId, connectionId, pairingRevision, requestId); status must resolve that same site binding.
 */
import type {Usage} from './contract.ts';
import { validSitePairingRevision } from '../../workforce/runtime/site-model-identity.ts';
import { isSiteReview, type SiteReviewSummary } from './site-team-review.ts';
export const FRONT_DESK_TEAM_ROLES = ['front-desk-enquiry-reception','front-desk-booking-coordinator','front-desk-callback-follow-up','front-desk-quote-intake','front-desk-supervisor'] as const;
type Role = typeof FRONT_DESK_TEAM_ROLES[number];
export type PaidCommand =
 | {kind:'assistant.draft'; requestId:string; text:string}
 | {kind:'team.start'; requestId:string; role:Role; text:string}
 | {kind:'team.status'; runId:string}
 | {kind:'team.lookup'; requestId:string};
export type SitePrincipal = Readonly<{kind:'front_desk_site'; companyId:string; connectionId:string; siteId:string; pairingRevision:string}>;
export type PaidResult =
 | {kind:'allowance_exhausted'; runId:string; usage:Usage}
 | {kind:'draft'; text:string; runId:string; usage:Usage}
 | {kind:'run'; runId:string; state:'queued'|'running'|'awaiting_approval'|'completed'|'failed'|'cancelled'; usage:Usage; summary?:SiteReviewSummary};
export type PaidDispatch = (input: Readonly<{principal:SitePrincipal; command:PaidCommand; authorize:()=>Promise<boolean>}>) => Promise<PaidResult|null>;
/** Exact database pairing:last-grant-update decimal text. No rounding, no unrecorded grant. */
export function validPaidGrantRevision(pairingRevision: string, value: unknown): value is string {
 if (!validSitePairingRevision(pairingRevision) || typeof value !== 'string') return false;
 const parts = value.split(':');
 return parts.length === 2 && parts[0] === pairingRevision && /^-?\d{1,16}(?:\.\d{1,6})?$/.test(parts[1]);
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (x:unknown): x is string => typeof x === 'string' && UUID.test(x);
const plain = (x:unknown): x is string => typeof x === 'string' && x.trim().length>0 && x.length<=1000 &&
 !Array.from(x).some(ch=>ch.charCodeAt(0)<32 || ch.charCodeAt(0)===127) &&
 !/[<>@]|https?:\/\/|www\.|\+?\d(?:[\s().-]?\d){7,}/i.test(x);
const exact = (p:Record<string,unknown>, keys:string[]) => Object.getPrototypeOf(p)===Object.prototype &&
 Object.keys(p).length===keys.length && keys.every(k=>Object.hasOwn(p,k));
export function parsePaidCommand(feature:string,p:Record<string,unknown>):PaidCommand|null {
 if(feature==='assistant.turn' && exact(p,['operation','request_id','text']) && p.operation==='draft' && id(p.request_id) && plain(p.text))
  return {kind:'assistant.draft',requestId:p.request_id,text:p.text.trim()};
 if(feature==='agent.run' && p.operation==='start' && exact(p,['operation','request_id','role','text']) && id(p.request_id) &&
  typeof p.role==='string' && FRONT_DESK_TEAM_ROLES.some(role=>role===p.role) && plain(p.text))
  return {kind:'team.start',requestId:p.request_id,role:p.role as Role,text:p.text.trim()};
 if(feature==='agent.run' && p.operation==='status' && exact(p,['operation','run_id']) && id(p.run_id))
  return {kind:'team.status',runId:p.run_id};
 if(feature==='agent.run' && p.operation==='status' && exact(p,['operation','request_id']) && id(p.request_id))
  return {kind:'team.lookup',requestId:p.request_id};
 return null;
}
const count = (x:unknown):x is number => typeof x==='number' && Number.isSafeInteger(x) && x>=0;
export function validatePaidResult(command:PaidCommand,result:PaidResult|null):PaidResult|null {
 if(!result || !id(result.runId) || !result.usage || !count(result.usage.tokens_in) || !count(result.usage.tokens_out) ||
  result.usage.embedding_tokens!==0 || typeof result.usage.cache_hit!=='boolean') return null;
 const usage={tokens_in:result.usage.tokens_in,tokens_out:result.usage.tokens_out,embedding_tokens:0,cache_hit:result.usage.cache_hit};
 if(command.kind==='assistant.draft' && result.kind==='allowance_exhausted' && usage.tokens_in===0 && usage.tokens_out===0 && !usage.cache_hit)
  return {kind:'allowance_exhausted',runId:result.runId,usage};
 if(command.kind==='assistant.draft' && result.kind==='draft' && typeof result.text==='string' && result.text.trim() && result.text.length<=4000)
  return {kind:'draft',text:result.text,runId:result.runId,usage};
 if(command.kind!=='assistant.draft' && result.kind==='run' &&
  ['queued','running','awaiting_approval','completed','failed','cancelled'].includes(result.state) &&
  (command.kind!=='team.status' || result.runId===command.runId))
  {
   const summary=result.summary;
   if(summary!==undefined && (result.state!=='completed' || !summary || !isSiteReview(summary.review) ||
     !count(summary.count) || summary.count>20 || typeof summary.truncated!=='boolean'))return null;
   return {kind:'run',runId:result.runId,state:result.state,usage,...(summary?{summary:{review:summary.review,count:summary.count,truncated:summary.truncated}}:{})};
  }
 return null;
}
