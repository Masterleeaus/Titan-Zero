import {windowRange} from '../../../../shared/attendance/interval.mjs';
import {cols,checkedRow,currentSession,lockStaff} from './records.mjs';
import {conflict,denied,unavailable} from './errors.mjs';
import {uuid} from './identity.mjs';
export async function readAttendance(c,identity,from,to){
 const {companyId:co,staffId:staff}=identity,range=windowRange(from,to);
 await lockStaff(c,co,staff);
 const rows=(await c.query(`SELECT ${cols} FROM public.staff_attendance_sessions
 WHERE company_id=$1 AND staff_id=$2 AND clock_in_at<$4 AND coalesce(clock_out_at,voided_at,'infinity'::timestamptz)>$3
 ORDER BY clock_in_at DESC,id LIMIT 501`,[co,staff,range.from,range.to])).rows;
 if(rows.length>500)throw conflict();
 return {...identity,from:range.from.toISOString(),to:range.to.toISOString(),current:await currentSession(c,co,staff),sessions:rows.map(r=>checkedRow(r,co,staff))};
}
export async function readAttendanceEvents(c,identity,id){
 if(!identity.canManage)throw denied();
 if(!uuid(id))throw TypeError('Invalid attendance session');
 const {companyId:co,staffId:staff}=identity;
 await lockStaff(c,co,staff);
 const exists=(await c.query('SELECT id FROM public.staff_attendance_sessions WHERE company_id=$1 AND staff_id=$2 AND id=$3',[co,staff,id])).rows[0];
 if(!exists)throw unavailable();
 const rows=(await c.query('SELECT action,actor_id AS "actorId",reason,before_state AS before,after_state AS after,recorded_at AS "recordedAt" FROM public.staff_attendance_events WHERE company_id=$1 AND staff_id=$2 AND session_id=$3 ORDER BY recorded_at,command_id LIMIT 201',[co,staff,id])).rows;
 if(rows.length>200)throw conflict();
 return {...identity,sessionId:id,events:rows.map(r=>({...r,before:r.before?checkedRow(r.before,co,staff):null,after:checkedRow(r.after,co,staff)}))};
}

