/** #920/#931: outcome and continuity intake from canonical server-side sources.
 * Adapted from native donor workforce-trust/trust-cycle.ts: verified effect,
 * policy compliance, no correction or reversal; never a permission decision.
 * Request/model data may supply an opaque lookup key only. The authoritative
 * resolver must bind source, company, agent and actual domain effect.
 */
import {hashAction} from './approval-signing.ts';
import type {AutonomyScope,EffectKind} from './earned-autonomy.ts';
const ID=/^[A-Za-z0-9._:-]{1,128}$/;
const HASH=/^[a-f0-9]{64}$/;
export const validTrustId=(v:unknown):v is string=>typeof v==='string'&&ID.test(v);
export const sameTrustScope=(a:AutonomyScope,b:AutonomyScope)=>!!a&&!!b&&a.companyId===b.companyId&&a.domain===b.domain&&a.action===b.action&&a.risk===b.risk&&a.policyRevision===b.policyRevision;
export function trustTime(value:unknown):number {
 if(typeof value!=='string')return NaN;
 const n=Date.parse(value);
 if(!Number.isFinite(n))return NaN;
 const canonical=new Date(n).toISOString();
 return value===canonical||value===canonical.replace('.000Z','Z')?n:NaN;
}
export function validTrustScope(s:AutonomyScope):boolean{
 return !!s&&[s.companyId,s.domain,s.action,s.policyRevision].every(validTrustId)&&['low','medium','high','critical'].includes(s.risk);
}
export interface CanonicalOutcomeReceipt {
 scope:AutonomyScope; effect:EffectKind; epochId:string; outputId:string; outputVersion:string;
 producerId:string; receiptId:string; observedAt:string; actualEffect:boolean; final:boolean;
 supervised:boolean; policyCompliant:boolean; corrected:boolean; reversed:boolean;
 sourceDigest:string;
}
export type OutcomeIntake=Readonly<{scope:AutonomyScope;epochId:string;outputId:string;outputVersion:string;
 producerId:string;sourceReceiptId:string;observedAt:string;sourceValidated:boolean}>;
export function assessCanonicalOutcome(scope:AutonomyScope,receipt:CanonicalOutcomeReceipt|null,now:Date):OutcomeIntake|null{
 if(!validTrustScope(scope)||!receipt||!sameTrustScope(scope,receipt.scope)||receipt.effect!=='non_transfer'||
 ![receipt.epochId,receipt.outputId,receipt.outputVersion,receipt.producerId,receipt.receiptId].every(validTrustId)||
 !HASH.test(receipt.sourceDigest)||receipt.actualEffect!==true||receipt.final!==true||receipt.supervised!==true||
 !Number.isFinite(now.getTime())||!Number.isFinite(trustTime(receipt.observedAt))||trustTime(receipt.observedAt)>now.getTime())return null;
 // Bind immutable source content to the version; the source receipt ID remains
 // stable across retries and epochs and cannot be used as a second logical output.
 return Object.freeze({scope:{...scope},epochId:receipt.epochId,outputId:receipt.outputId,
  outputVersion:hashAction('autonomy.output.source.v1',{version:receipt.outputVersion,digest:receipt.sourceDigest}),
  producerId:receipt.producerId,sourceReceiptId:receipt.receiptId,observedAt:new Date(trustTime(receipt.observedAt)).toISOString(),
  sourceValidated:receipt.policyCompliant===true&&receipt.corrected===false&&receipt.reversed===false});
}
export interface CanonicalContinuityReceipt {
 scope:AutonomyScope;epochId:string;observationId:string;observerId:string;sourceDigest:string;
 observedFrom:string;observedThrough:string;continuous:boolean;independent:boolean;interrupted:boolean;
}
export type ContinuityIntake=Readonly<{scope:AutonomyScope;epochId:string;observationId:string;observerId:string;sourceDigest:string;observedFrom:string;observedThrough:string}>;
export function assessContinuity(scope:AutonomyScope,r:CanonicalContinuityReceipt|null,now:Date):ContinuityIntake|null{
 if(!validTrustScope(scope)||!r||!sameTrustScope(scope,r.scope)||![r.epochId,r.observationId,r.observerId].every(validTrustId)||
 !HASH.test(r.sourceDigest)||r.continuous!==true||r.independent!==true||r.interrupted!==false||!Number.isFinite(now.getTime()))return null;
 const from=trustTime(r.observedFrom),through=trustTime(r.observedThrough);
 if(!Number.isFinite(from)||!Number.isFinite(through)||through<=from||through>now.getTime())return null;
 return Object.freeze({scope:{...scope},epochId:r.epochId,observationId:r.observationId,observerId:r.observerId,
 sourceDigest:r.sourceDigest,observedFrom:new Date(from).toISOString(),observedThrough:new Date(through).toISOString()});
}
