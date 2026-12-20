import {paging} from './validation.mjs';
import {property} from './scope.mjs';
// Adapted donor property-issue-scan: count distinct completed visits, not retries.
// Advisory only. No issue creation, risk certification or background scheduler.
export function recurrenceSeverity(occurrences,fixNow){
 if(!Number.isSafeInteger(occurrences)||occurrences<2||!Number.isSafeInteger(fixNow)||fixNow<0||fixNow>occurrences)throw Error('Invalid recurrence evidence');
 return fixNow>=2?'critical':occurrences>=4?'major':occurrences>=3?'moderate':'minor';
}
export async function readRecurringReview(c,co,pid,input={}){
 if(!await property(c,co,pid))return null;const {limit,offset}=paging(input);
 const rows=(await c.query(`SELECT j.company_id AS "companyId",j.property_id AS "propertyId",ci.section AS area,ci.item_key AS "itemKey",max(ci.label) AS title,count(DISTINCT v.id)::int AS occurrences,count(DISTINCT v.id) FILTER(WHERE ci.disposition='fix_now')::int AS "fixNow",max(v.completed_at) AS "lastObservedAt"
 FROM public.visit_checklist_items ci JOIN public.visits v ON v.company_id=ci.company_id AND v.id=ci.visit_id JOIN public.work_orders j ON j.company_id=v.company_id AND j.id=v.work_order_id
 WHERE ci.company_id=$1 AND j.property_id=$2 AND v.status='completed' AND v.completed_at>=now()-interval '365 days' AND v.completed_at<=now() AND ci.disposition IN ('fix_now','monitor') AND ci.section<>'Closing'
 GROUP BY j.company_id,j.property_id,ci.section,ci.item_key HAVING count(DISTINCT v.id)>=2 ORDER BY count(DISTINCT v.id) FILTER(WHERE ci.disposition='fix_now') DESC,count(DISTINCT v.id) DESC,ci.section,ci.item_key LIMIT $3 OFFSET $4`,[co,pid,limit+1,offset])).rows;
 if(rows.length>limit+1||rows.some(r=>r.companyId!==co||r.propertyId!==pid))throw Error('Recurrence scope mismatch');
 return {companyId:co,propertyId:pid,offset,limit,hasMore:rows.length>limit,rows:rows.slice(0,limit).map(r=>({...r,suggestedSeverity:recurrenceSeverity(r.occurrences,r.fixNow),reviewOnly:true,automaticActionAuthorized:false}))};
}
