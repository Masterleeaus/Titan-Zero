import {instant} from '../../../../shared/attendance/interval.mjs';
import {uuid} from './identity.mjs';
import {conflict} from './errors.mjs';
export const cols='id,company_id AS "companyId",staff_id AS "staffId",clock_in_at AS "clockInAt",clock_out_at AS "clockOutAt",voided_at AS "voidedAt",version';
export const isOpen=r=>r.clockOutAt==null&&r.voidedAt==null;
export function checkedRow(r,co,staff){
 if(!r||r.companyId!==co||r.staffId!==staff||!uuid(r.id)||!Number.isSafeInteger(r.version)||r.version<1)throw conflict();
 const start=instant(r.clockInAt),end=r.clockOutAt==null?null:instant(r.clockOutAt),voided=r.voidedAt==null?null:instant(r.voidedAt);
 if((end&&end<=start)||(voided&&voided<start))throw conflict();
 return {id:r.id,companyId:co,staffId:staff,clockInAt:start.toISOString(),clockOutAt:end?.toISOString()??null,voidedAt:voided?.toISOString()??null,version:r.version};
}
export async function clockNow(c){
 return instant((await c.query('SELECT clock_timestamp() AS now')).rows[0]?.now);
}
export async function lockStaff(c,co,staff){
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[co+':attendance:staff:'+staff]);
}
export async function lockedSession(c,co,staff,id){
 const rows=(await c.query('SELECT '+cols+' FROM public.staff_attendance_sessions WHERE company_id=$1 AND staff_id=$2 AND id=$3 FOR UPDATE',[co,staff,id])).rows;
 return rows[0]?checkedRow(rows[0],co,staff):null;
}
export async function currentSession(c,co,staff){
 const rows=(await c.query('SELECT '+cols+' FROM public.staff_attendance_sessions WHERE company_id=$1 AND staff_id=$2 AND clock_out_at IS NULL AND voided_at IS NULL LIMIT 2',[co,staff])).rows;
 if(rows.length>1)throw conflict();
 return rows[0]?checkedRow(rows[0],co,staff):null;
}
export async function ensureNoOverlap(c,co,staff,start,end,except=null){
 const found=(await c.query(`SELECT id FROM public.staff_attendance_sessions
 WHERE company_id=$1 AND staff_id=$2 AND voided_at IS NULL AND ($5::uuid IS NULL OR id<>$5)
 AND clock_in_at<coalesce($4::timestamptz,'infinity'::timestamptz)
 AND coalesce(clock_out_at,'infinity'::timestamptz)>$3::timestamptz LIMIT 1`,[co,staff,start,end,except])).rows;
 if(found.length)throw conflict();
}

