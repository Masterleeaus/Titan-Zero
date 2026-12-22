import {ids,text,integer} from './validation.mjs';
import {readNote} from './note-store.mjs';
import {audit,conflict,job} from './scope.mjs';
import {planReview,sameReview} from './review-policy.mjs';
import {reviewRow} from './review-projection.mjs';
export const reviewCols='id,company_id AS "companyId",job_id AS "jobId",capture_id AS "captureId",version,actor_id AS "actorId",action,state,title,due_at AS "dueAt",reason,snoozed_until AS "snoozedUntil",recorded_at AS "recordedAt"';
export async function latestReview(c,co,j,id){ids(co,j,id);return reviewRow((await c.query('SELECT '+reviewCols+' FROM public.field_capture_reviews WHERE company_id=$1 AND job_id=$2 AND capture_id=$3 ORDER BY version DESC LIMIT 1',[co,j,id])).rows[0],co,j,id);}
export async function reviewHistory(c,co,j,id,offset=0){if(!await readNote(c,co,j,id))return null;integer(offset,0,100000);const rows=(await c.query('SELECT '+reviewCols+' FROM public.field_capture_reviews WHERE company_id=$1 AND job_id=$2 AND capture_id=$3 ORDER BY version DESC LIMIT 31 OFFSET $4',[co,j,id,offset])).rows;if(rows.length>31)throw Error('History limit');return {companyId:co,jobId:j,captureId:id,offset,limit:30,hasMore:rows.length>30,rows:rows.slice(0,30).map(r=>reviewRow(r,co,j,id))};}
export async function recordReview(c,co,j,id,actor,input){
 ids(co,j,id,input.id);text(actor,255);if(!await job(c,co,j,true)||!await readNote(c,co,j,id))return null;
 const replay=reviewRow((await c.query('SELECT '+reviewCols+' FROM public.field_capture_reviews WHERE company_id=$1 AND job_id=$2 AND capture_id=$3 AND id=$4',[co,j,id,input.id])).rows[0],co,j,id);
 if(replay){if(!sameReview(replay,input,actor))conflict();return replay;}
 const prior=await latestReview(c,co,j,id),now=(await c.query('SELECT now() AS at')).rows[0].at,plan=planReview(prior,input,now);
 const row=reviewRow((await c.query('INSERT INTO public.field_capture_reviews(id,company_id,job_id,capture_id,version,actor_id,action,state,title,due_at,reason,snoozed_until) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING RETURNING '+reviewCols,[input.id,co,j,id,plan.version,actor,plan.action,plan.state,plan.title,plan.dueAt,plan.reason,plan.snoozedUntil])).rows[0],co,j,id);
 if(!row)conflict();await audit(c,co,actor,'review',row.id);return row;
}
