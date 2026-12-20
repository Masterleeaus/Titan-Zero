import {ids,text} from './validation.mjs';
import {scoped,conflict,audit} from './scope.mjs';
const cols='id,company_id AS "companyId",property_id AS "propertyId",issue_id AS "issueId",actor_id AS "actorId",action,previous_status AS "previousStatus",status,severity,reason,created_at AS "createdAt"';
export async function priorEvent(c,co,pid,eventId){ids(co,pid,eventId);return scoped((await c.query('SELECT '+cols+' FROM public.property_issue_events WHERE company_id=$1 AND property_id=$2 AND id=$3',[co,pid,eventId])).rows,co,pid,1)[0]??null;}
export function verifyEvent(event,expected){if(!event||Object.entries(expected).some(([k,v])=>event[k]!==v))conflict();return event;}
export async function appendEvent(c,co,pid,actor,event){
 ids(co,pid,event.id,event.issueId);text(actor,255);
 const rows=(await c.query('INSERT INTO public.property_issue_events(id,company_id,property_id,issue_id,actor_id,action,previous_status,status,severity,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(id) DO NOTHING RETURNING '+cols,[event.id,co,pid,event.issueId,actor,event.action,event.previousStatus,event.status,event.severity,event.reason])).rows;
 const row=scoped(rows,co,pid,1)[0];if(!row)conflict();
 await audit(c,co,actor,'site.issue.event',row.id);return row;
}
