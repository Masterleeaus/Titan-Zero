/** #920: authenticated independent verification. No arbitrary actor, tenant or
 * source authority from the request. The writer is explicitly injected and
 * remains unavailable until the draft persistence and canonical resolver are enabled.
 */
import type {AutonomyScope,EvidenceRecord} from './earned-autonomy.ts';
import {assessCanonicalOutcome,validTrustId,validTrustScope,sameTrustScope,type CanonicalOutcomeReceipt} from './earned-autonomy-intake.ts';
type Verdict=EvidenceRecord['verdict'];
const VERDICTS:readonly Verdict[]=['correct','incorrect','unconfirmed','disputed','revoked'];
export interface VerificationRequest {
 scope:AutonomyScope;outputId:string;outputVersion:string;expectedRevision:number;verdict:Verdict;
}
export type VerificationResult={kind:'recorded';revision:number}|{kind:'invalid'|'forbidden'|'conflict'|'source_unverified'};
export interface AutonomyVerificationService {verify(companyId:string,actorId:string,input:unknown):Promise<VerificationResult>}
export function parseVerification(companyId:string,input:unknown):VerificationRequest|null{
 if(!input||typeof input!=='object'||Array.isArray(input))return null;
 const v=input as Record<string,unknown>;
 const fields=['domain','action','risk','policyRevision','outputId','outputVersion','expectedRevision','verdict'];
 if(Object.keys(v).length!==fields.length||!fields.every(k=>Object.hasOwn(v,k)))return null;
 if(![v.domain,v.action,v.risk,v.policyRevision,v.outputId,v.outputVersion].every(validTrustId)||
 typeof v.expectedRevision!=='number'||!Number.isInteger(v.expectedRevision)||v.expectedRevision<0||v.expectedRevision>=2147483647||
 !VERDICTS.includes(v.verdict as Verdict))return null;
 const scope={companyId,domain:v.domain as string,action:v.action as string,risk:v.risk as string,policyRevision:v.policyRevision as string};
 if(!validTrustScope(scope))return null;
 return {scope,outputId:v.outputId as string,outputVersion:v.outputVersion as string,expectedRevision:v.expectedRevision,verdict:v.verdict as Verdict};
}
export interface VerificationTx {
 role(actorId:string):Promise<'owner'|'admin'|null>;
 evidence(outputId:string):Promise<EvidenceRecord|null>;
 resolveSource(evidence:EvidenceRecord):Promise<CanonicalOutcomeReceipt|null>;
 append(actorId:string,request:VerificationRequest):Promise<number>;
}
export interface VerificationTransaction {run<T>(scope:AutonomyScope,work:(tx:VerificationTx)=>Promise<T>):Promise<T>}
export function createAutonomyVerification(deps:VerificationTransaction,now:()=>Date=()=>new Date()):AutonomyVerificationService{
 return {async verify(companyId,actorId,input){
  const request=parseVerification(companyId,input);
  if(!request)return {kind:'invalid'};
  if(!validTrustId(actorId))return {kind:'forbidden'};
  try{return await deps.run<VerificationResult>(request.scope,async tx=>{
   const role=await tx.role(actorId);
   if(role!=='owner'&&role!=='admin')return {kind:'forbidden'};
   const e=await tx.evidence(request.outputId);
   if(!e||!sameTrustScope(e.scope,request.scope)||e.outputId!==request.outputId||e.outputVersion!==request.outputVersion)return {kind:'conflict'};
   // Negative corrections never require a still-valid source. Otherwise a
   // failed source would block reporting the very problem that revokes trust.
   if(request.verdict==='correct'){
    if(e.producerId===actorId||!validTrustId(e.producerId))return {kind:'forbidden'};
    if(e.sourceValidated!==true||!e.final||!e.supervised||!e.supervisionEpochId)return {kind:'source_unverified'};
    const source=assessCanonicalOutcome(request.scope,await tx.resolveSource(e),now());
    if(!source||source.sourceValidated!==true||source.outputId!==e.outputId||source.outputVersion!==e.outputVersion||
     source.epochId!==e.supervisionEpochId||source.producerId!==e.producerId||source.sourceReceiptId!==e.sourceReceiptId||
     Date.parse(source.observedAt)!==Date.parse(e.observedAt))return {kind:'source_unverified'};
   }
   const currentRole=await tx.role(actorId);
   if(currentRole!=='owner'&&currentRole!=='admin')return {kind:'forbidden'};
   const revision=await tx.append(actorId,request);
   if(revision!==request.expectedRevision+1)throw Error('Unexpected verification revision');
   return {kind:'recorded',revision};
  });}catch(err){
   const code=err&&typeof err==='object'&&'code' in err?err.code:null;
   if(code==='40001')return {kind:'conflict'};
   if(code==='42501')return {kind:'forbidden'};
   throw err;
  }
 }};
}
