import {windowRange,elapsedSeconds} from '../../../../shared/attendance/interval.mjs';
import {cols,checkedRow,lockStaff,clockNow} from './records.mjs';
import {conflict,denied} from './errors.mjs';
// Raw attendance evidence only. No award, break, overtime or wage calculation.
export async function attendanceExport(c,identity,from,to,confirmed){
 if(!identity.canManage||confirmed!==true)throw denied();
 const {companyId:co,staffId:staff}=identity,range=windowRange(from,to);
 await lockStaff(c,co,staff);
 const now=await clockNow(c);
 if(range.to>now)throw conflict();
 const rows=(await c.query(`SELECT ${cols} FROM public.staff_attendance_sessions
 WHERE company_id=$1 AND staff_id=$2 AND voided_at IS NULL AND clock_in_at<$4
 AND coalesce(clock_out_at,'infinity'::timestamptz)>$3 ORDER BY clock_in_at,id LIMIT 1001`,[co,staff,range.from,range.to])).rows;
 if(rows.length>1000)throw conflict();
 let last=null,total=0;
 const sessions=rows.map(r=>{
  const s=checkedRow(r,co,staff);
  if(!s.clockOutAt||s.voidedAt||new Date(s.clockOutAt)>now||(last&&new Date(s.clockInAt)<last))throw conflict();
  last=new Date(s.clockOutAt);
  const elapsed=elapsedSeconds(s.clockInAt,s.clockOutAt,range);total+=elapsed;
  return {...s,elapsedSeconds:elapsed};
 });
 return {...identity,from:range.from.toISOString(),to:range.to.toISOString(),observedAt:now.toISOString(),sessions,totalElapsedSeconds:total,kind:'raw_attendance_evidence',payrollCalculated:false};
}

