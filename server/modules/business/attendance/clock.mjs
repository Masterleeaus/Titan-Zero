// Adapted behavior: donor apps/web/lib/operations/time-clock.ts.
import {attendanceCommand} from './commands.mjs';
import {cols,currentSession,lockedSession,ensureNoOverlap} from './records.mjs';
import {uuid} from './identity.mjs';
import {conflict,unavailable} from './errors.mjs';
export async function clockIn(c,identity,commandId){
 const {companyId:co,staffId:staff}=identity;
 return attendanceCommand(c,identity,commandId,'clock_in',null,async now=>{
  if(await currentSession(c,co,staff))throw conflict();
  await ensureNoOverlap(c,co,staff,now,null);
  const after=(await c.query('INSERT INTO public.staff_attendance_sessions(company_id,staff_id,clock_in_at) VALUES($1,$2,$3) RETURNING '+cols,[co,staff,now])).rows[0];
  return {before:null,after};
 });
}
export async function clockOut(c,identity,commandId,id,version){
 if(!uuid(id)||!Number.isSafeInteger(version)||version<1)throw TypeError('Invalid clock version');
 const {companyId:co,staffId:staff}=identity;
 return attendanceCommand(c,identity,commandId,'clock_out',[id,version],async now=>{
  const before=await lockedSession(c,co,staff,id);
  if(!before)throw unavailable();
  if(before.version!==version||before.clockOutAt!==null||before.voidedAt!==null||new Date(before.clockInAt)>=now)throw conflict();
  const after=(await c.query('UPDATE public.staff_attendance_sessions SET clock_out_at=$4,version=version+1 WHERE company_id=$1 AND staff_id=$2 AND id=$3 AND version=$5 RETURNING '+cols,[co,staff,id,now,version])).rows[0];
  return {before,after};
 });
}

