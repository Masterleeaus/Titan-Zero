import {ids,text,enumValue,severities,statuses,paging,revision} from './validation.mjs';
import {property,scoped,page,conflict} from './scope.mjs';
import {planIssueReview} from './issue-policy.mjs';
import {priorEvent,verifyEvent,appendEvent} from './issue-events.mjs';
const cols='id,company_id AS "companyId",property_id AS "propertyId",area,item_key AS "itemKey",title,description,severity,status,occurrence_count AS "occurrenceCount",auto_detected AS "autoDetected",first_noted_at AS "firstNotedAt",last_noted_at AS "lastNotedAt",resolved_at AS "resolvedAt",resolved_note AS "resolvedNote",updated_at::text AS revision';
async function get(c,co,pid,i){return scoped((await c.query('SELECT '+cols+' FROM public.property_issues WHERE company_id=$1 AND property_id=$2 AND id=$3 FOR UPDATE',[co,pid,i])).rows,co,pid,1)[0]??null;}
export async function listIssues(c,co,pid,input={}){if(!await property(c,co,pid))return null;const {limit,offset}=paging(input);const state=input.status??'active';if(!['active','all',...statuses].includes(state))throw TypeError('Invalid filter');const rows=(await c.query("SELECT "+cols+" FROM public.property_issues WHERE company_id=$1 AND property_id=$2 AND ($3='all' OR ($3='active' AND status IN ('open','monitoring','referred')) OR status=$3) ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'major' THEN 1 WHEN 'moderate' THEN 2 ELSE 3 END,last_noted_at DESC,id LIMIT $4 OFFSET $5",[co,pid,state,limit+1,offset])).rows;return page(rows,co,pid,input);}
export async function createIssue(c,co,pid,actor,input){
 ids(co,pid,input.id,input.eventId);if(!await property(c,co,pid,true))return null;
 const area=text(input.area,200),itemKey=text(input.itemKey,200),title=text(input.title,500),description=text(input.description,4000),severity=enumValue(input.severity,severities);
 const expected={issueId:input.id,actorId:actor,action:'created',previousStatus:null,status:'open',severity,reason:description.slice(0,2000)};
 const replay=await priorEvent(c,co,pid,input.eventId);
 if(replay){verifyEvent(replay,expected);const row=await get(c,co,pid,input.id);if(!row||row.area!==area||row.itemKey!==itemKey||row.title!==title||row.description!==description)conflict();return row;}
 const duplicate=(await c.query("SELECT id FROM public.property_issues WHERE company_id=$1 AND property_id=$2 AND lower(btrim(area))=lower($3) AND lower(btrim(item_key))=lower($4) AND status IN ('open','monitoring','referred') LIMIT 1",[co,pid,area,itemKey])).rows;
 if(duplicate.length)conflict();
 const row=scoped((await c.query("INSERT INTO public.property_issues(id,company_id,property_id,area,item_key,title,description,severity,status,auto_detected) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'open',false) ON CONFLICT(id) DO NOTHING RETURNING "+cols,[input.id,co,pid,area,itemKey,title,description,severity])).rows,co,pid,1)[0];
 if(!row)conflict();await appendEvent(c,co,pid,actor,{id:input.eventId,...expected});return row;
}
export async function reviewIssue(c,co,pid,actor,input){
 ids(co,pid,input.id,input.eventId);if(!await property(c,co,pid,true))return null;
 const row=await get(c,co,pid,input.id);if(!row)return null;
 const status=enumValue(input.status,statuses),severity=enumValue(input.severity,severities),reason=text(input.reason,2000),rev=revision(input.revision);
 const replay=await priorEvent(c,co,pid,input.eventId);
 if(replay){verifyEvent(replay,{issueId:input.id,actorId:actor,action:'reviewed',status,severity,reason});return row;}
 if(row.revision!==rev)conflict();const plan=planIssueReview(row,input);
 if(plan.reopened){const dup=(await c.query("SELECT id FROM public.property_issues WHERE company_id=$1 AND property_id=$2 AND id<>$3 AND lower(btrim(area))=lower(btrim($4)) AND lower(btrim(item_key))=lower(btrim($5)) AND status IN ('open','monitoring','referred') LIMIT 1",[co,pid,row.id,row.area,row.itemKey])).rows;if(dup.length)conflict();}
 const updated=scoped((await c.query("UPDATE public.property_issues SET status=$4,severity=$5,resolved_at=CASE WHEN $4='resolved' THEN clock_timestamp() ELSE NULL END,resolved_note=CASE WHEN $4='resolved' THEN $6 ELSE NULL END,updated_at=clock_timestamp() WHERE company_id=$1 AND property_id=$2 AND id=$3 AND updated_at=$7::timestamptz RETURNING "+cols,[co,pid,row.id,status,severity,reason,rev])).rows,co,pid,1)[0];
 if(!updated)conflict();await appendEvent(c,co,pid,actor,{id:input.eventId,issueId:row.id,action:'reviewed',previousStatus:plan.previousStatus,status,severity,reason});return updated;
}
