import {integer,pick,timestamp} from './validation.mjs';
import {job} from './scope.mjs';
import {noteRow,noteCols,readNote} from './note-store.mjs';
import {reviewRow,reviewStatus} from './review-projection.mjs';
import {latestReview} from './review-store.mjs';
import {commitmentCandidates} from './commitment-candidates.mjs';
const modes=['review','commitments','all'];
export function queueItem(note,review,now){return {...note,review,status:reviewStatus(review,now),candidates:commitmentCandidates(note.originalText)};}
export async function captureDetail(c,co,j,id){const note=await readNote(c,co,j,id);if(!note)return null;const review=await latestReview(c,co,j,id),at=timestamp((await c.query('SELECT now() AS at')).rows[0].at);return {companyId:co,jobId:j,observedAt:at,item:queueItem(note,review,at)};}
export async function captureQueue(c,co,j,mode='review',offset=0){
 if(!await job(c,co,j))return null;pick(mode,modes);integer(offset,0,100000);
 // Filter before pagination, not after. Latest review snapshot and observation share one statement.
 const rows=(await c.query(`WITH current_notes AS (
 SELECT n.*,r.id AS review_id,r.state AS review_state,r.snoozed_until,r.due_at,r.recorded_at,
 CASE WHEN r.id IS NULL THEN NULL ELSE jsonb_build_object('id',r.id,'companyId',r.company_id,'jobId',r.job_id,'captureId',r.capture_id,'version',r.version,'actorId',r.actor_id,'action',r.action,'state',r.state,'title',r.title,'dueAt',r.due_at,'reason',r.reason,'snoozedUntil',r.snoozed_until,'recordedAt',r.recorded_at) END AS review
 FROM public.field_capture_notes n LEFT JOIN LATERAL (SELECT * FROM public.field_capture_reviews WHERE company_id=n.company_id AND job_id=n.job_id AND capture_id=n.id ORDER BY version DESC LIMIT 1) r ON true
 WHERE n.company_id=$1 AND n.job_id=$2
 ), filtered AS (
 SELECT ${noteCols},review FROM current_notes WHERE $3='all' OR ($3='review' AND (review_id IS NULL OR (review_state='snoozed' AND snoozed_until<=now()))) OR ($3='commitments' AND review_state='confirmed')
 ORDER BY CASE WHEN $3='commitments' THEN due_at END ASC NULLS LAST,created_at,id LIMIT 31 OFFSET $4
 ) SELECT now() AS at,coalesce((SELECT jsonb_agg(f ORDER BY CASE WHEN $3='commitments' THEN (f.review->>'dueAt')::timestamptz END ASC NULLS LAST,f."createdAt",f.id) FROM filtered f),'[]'::jsonb) AS items`,[co,j,mode,offset])).rows;
 if(rows.length!==1||!Array.isArray(rows[0].items)||rows[0].items.length>31)throw Error('Queue snapshot limit');
 const at=timestamp(rows[0].at),seen=new Set(),items=rows[0].items.slice(0,30).map(r=>{const note=noteRow(r,co,j);if(seen.has(note.id))throw Error('Duplicate capture');seen.add(note.id);const item=queueItem(note,reviewRow(r.review,co,j,note.id),at);if(mode==='review'&&!item.status.reviewDue||mode==='commitments'&&!item.status.commitmentOpen)throw Error('Queue state mismatch');return item;});
 return {companyId:co,jobId:j,mode,offset,limit:30,hasMore:rows[0].items.length>30,observedAt:at,rows:items};
}
