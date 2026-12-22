import {dateKey,zone,uuid,validActor} from './validation.mjs';
import {buildFieldDay} from './day-projection.mjs';
// Single statement pins day bounds and all relevant assigned visit records.
// Actor comes from authenticated membership, never from query/body.
// Include events recorded on the selected day even if scheduled outside it.
const sql=`WITH bounds AS (
 SELECT nullif(current_setting('app.company_id',true),'')::uuid AS company_id,
 $2::text AS actor_id,($3::date::timestamp AT TIME ZONE $4) AS starts,
 (($3::date+1)::timestamp AT TIME ZONE $4) AS ends,now() AS observed
), scoped AS (
 SELECT v.id,v.company_id AS "companyId",v.work_order_id AS "jobId",v.assigned_user_id AS "assignedUserId",j.title,v.status,j.status AS "jobStatus",v.scheduled_start AS "scheduledStart",v.scheduled_end AS "scheduledEnd",v.arrived_at AS "arrivedAt",v.completed_at AS "completedAt"
 FROM public.visits v JOIN public.work_orders j ON j.company_id=v.company_id AND j.id=v.work_order_id JOIN bounds b ON b.company_id=v.company_id
 WHERE v.company_id=$1 AND v.assigned_user_id::text=b.actor_id AND
 ((v.scheduled_start<b.ends AND v.scheduled_end>b.starts) OR (v.scheduled_start>=b.starts AND v.scheduled_start<b.ends) OR (v.arrived_at>=b.starts AND v.arrived_at<b.ends) OR (v.completed_at>=b.starts AND v.completed_at<b.ends))
 ORDER BY v.scheduled_start,v.id LIMIT 201
)
SELECT company_id AS "companyId",actor_id AS "actorId",starts AS start,ends AS end,observed AS "observedAt",coalesce((SELECT jsonb_agg(s ORDER BY s."scheduledStart",s.id) FROM scoped s),'[]'::jsonb) AS visits FROM bounds`;
export async function readFieldDay(client,co,actor,date,timezone){
 if(!uuid(co)||!validActor(actor))throw TypeError('Invalid field scope');dateKey(date);zone(timezone);
 const rows=(await client.query(sql,[co,actor,date,timezone])).rows;if(rows.length!==1)throw Error('Field day unavailable');return buildFieldDay(co,actor,date,timezone,rows[0]);
}
