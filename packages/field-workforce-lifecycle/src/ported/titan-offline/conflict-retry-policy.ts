// Donor e74cfa4523de1fc33fa7c7b867cc90accecc2923; packages/titan-platform/src/ported/titan-offline/conflict-retry-policy.ts; blob f44a34d38319ae1460d7036d78ab419e704516cd.
// Ported from Titan Zero extension (portable-core): titan-offline/conflict-retry-policy.mjs
const FORBIDDEN=new Set(['tenant_id','tenant_company_id','workspace_tenant_id']);
type OfflineRetryRecord = Readonly<{ company_id?: unknown; retry_count?: unknown; terminal?: unknown }>;
export type RetryConfiguration = Readonly<{ clock?: () => number; base_delay_ms?: number; max_delay_ms?: number; max_retries?: number }>;
type OfflineRetryOptions = Readonly<{ company_id?: unknown; failure_class?: unknown; at?: unknown; base_delay_ms?: unknown; max_delay_ms?: unknown; max_retries?: unknown }>;
const clone=<T>(value:T):T=>value==null?value:(globalThis as { structuredClone?: typeof structuredClone }).structuredClone?structuredClone(value):JSON.parse(JSON.stringify(value)) as T;
const text=(value:unknown,field:string)=>{const out=String(value??'').trim();if(!out)throw new Error(`${field}-required`);return out;};
function rejectLegacy(value:unknown,path='retry-policy'){
  if(!value||typeof value!=='object')return;
  if(Array.isArray(value)){value.forEach((child,index)=>rejectLegacy(child,`${path}[${index}]`));return;}
  for(const [key,child] of Object.entries(value)){
    if(FORBIDDEN.has(key))throw new Error(`legacy-company-boundary:${path}.${key}`);
    rejectLegacy(child,`${path}.${key}`);
  }
}
const TRANSIENT=new Set(['network_unavailable','timeout_before_dispatch','provider_unavailable','rate_limited','offline']);
const CONFLICT=new Set(['stale_state_conflict','version_conflict','concurrent_update']);
const AMBIGUOUS=new Set(['unknown_effect_outcome','timeout_after_dispatch','provider_response_lost','effect_status_unknown']);
const BLOCKED=new Set(['authority_denied','validation_failed','policy_denied','terminal_failure','cancelled']);
function delayFor(retryCount:number,baseDelayMs:number,maxDelayMs:number){
  const exp=Math.max(0,Math.min(10,retryCount-1));
  return Math.min(maxDelayMs,baseDelayMs*(2**exp));
}
export function createOfflineConflictRetryPolicy({clock=()=>Date.now(),base_delay_ms=1000,max_delay_ms=60000,max_retries=5}:RetryConfiguration={}){
  return Object.freeze({
    evaluate<T extends OfflineRetryRecord>(rawRecord:T,options:OfflineRetryOptions={}){
      rejectLegacy(rawRecord,'retry.record'); rejectLegacy(options,'retry.options');
      const record=clone(rawRecord); const company_id=text(record.company_id,'company_id');
      const requested=String(options.company_id??'').trim(); if(requested&&requested!==company_id)throw new Error('cross-company:retry-policy');
      const failure_class=text(options.failure_class,'failure_class').toLowerCase();
      const at=Number(options.at??clock());
      const retryCount=Number(record.retry_count||0);
      const retryMax=Number(options.max_retries??max_retries);
      let disposition='manual_review_required',retryAllowed=false,requiresReview=true;
      let nextRetryAt:number|null=null;
      if(record.terminal){disposition='blocked';requiresReview=false;}
      else if(TRANSIENT.has(failure_class)){
        if(retryCount>=retryMax){disposition='retry_exhausted';}
        else {disposition='retry_scheduled';retryAllowed=true;requiresReview=false;nextRetryAt=at+delayFor(retryCount+1,Number(options.base_delay_ms??base_delay_ms),Number(options.max_delay_ms??max_delay_ms));}
      } else if(CONFLICT.has(failure_class)){disposition='conflict_review_required';}
      else if(AMBIGUOUS.has(failure_class)){disposition='manual_review_required';}
      else if(BLOCKED.has(failure_class)){disposition='blocked';requiresReview=false;}
      const nextRetryCount=retryAllowed?retryCount+1:retryCount;
      return Object.freeze({
        ...record,
        retry_policy_schema:'titan.offline.conflict-retry.v1',
        failure_class,disposition,retry_allowed:retryAllowed,retry_count:nextRetryCount,max_retries:retryMax,
        retry_evaluated_at:at,next_retry_at:nextRetryAt,requires_review:requiresReview,
        requires_explicit_resume:true,automatic_effect_replay:false,effect_replay_allowed:false,authority_neutral:true,
      });
    }
  });
}
