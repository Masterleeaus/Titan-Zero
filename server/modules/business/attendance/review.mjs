import {instant,interval} from '../../../../shared/attendance/interval.mjs';
import {attendanceCommand} from './commands.mjs';
import {cols,lockedSession,ensureNoOverlap} from './records.mjs';
import {uuid} from './identity.mjs';
import {conflict,unavailable,denied} from './errors.mjs';
function check(identity,id,version,reason){
 if(!identity.canManage)throw denied();
 if(!uuid(id)||!Number.isSafeInteger(version)||version<1||typeof reason!=='string'||reason.trim().length<1||reason.length>1000)throw TypeError('Correction reason and version required');
 return reason.trim();
}
export async function correctClock(c,identity,commandId,id,version,start,end,reason){
 reason=check(identity,id,version,reason);
 const a=instant(start),b=instant(end),{companyId:co,staffId:staff}=identity;
 return attendanceCommand(c,identity,commandId,'correct',[id,version,a.toISOString(),b.toISOString(),reason],async now=>{
  interval(a,b,now);
  const before=await lockedSession(c,co,staff,id);
  if(!before)throw unavailable();
  if(before.version!==version||!before.clockOutAt||before.voidedAt)throw conflict();
  await ensureNoOverlap(c,co,staff,a,b,id);
  const after=(await c.query('UPDATE public.staff_attendance_sessions SET clock_in_at=$4,clock_out_at=$5,version=version+1 WHERE company_id=$1 AND staff_id=$2 AND id=$3 AND version=$6 RETURNING '+cols,[co,staff,id,a,b,version])).rows[0];
  return {before,after,reason};
 });
}
export async function voidClock(c,identity,commandId,id,version,reason){
 reason=check(identity,id,version,reason);
 const {companyId:co,staffId:staff}=identity;
 return attendanceCommand(c,identity,commandId,'void',[id,version,reason],async now=>{
  const before=await lockedSession(c,co,staff,id);
  if(!before)throw unavailable();
  if(before.version!==version||before.voidedAt)throw conflict();
  const after=(await c.query('UPDATE public.staff_attendance_sessions SET voided_at=$4,version=version+1 WHERE company_id=$1 AND staff_id=$2 AND id=$3 AND version=$5 RETURNING '+cols,[co,staff,id,now,version])).rows[0];
  return {before,after,reason};
 });
}

