// The command ledger is append-only. Same exact command replays its receipt;
// a different payload with the same actor/key is a conflict, never a new action.
import {createHash} from 'node:crypto';
import {uuid} from './identity.mjs';
import {conflict} from './errors.mjs';
import {lockStaff,clockNow,checkedRow} from './records.mjs';
export function commandFingerprint(action,staff,payload){
 return createHash('sha256').update(JSON.stringify([action,staff,payload])).digest('hex');
}
export async function attendanceCommand(c,identity,commandId,action,payload,apply){
 if(!uuid(commandId))throw TypeError('Invalid command identity');
 const {companyId:co,actorId:actor,staffId:staff}=identity;
 const key=commandId.toLowerCase(),fingerprint=commandFingerprint(action,staff,payload);
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[co+':attendance:command:'+actor+':'+key]);
 const previous=(await c.query('SELECT fingerprint,staff_id,action,after_state FROM public.staff_attendance_events WHERE company_id=$1 AND actor_id=$2 AND command_id=$3',[co,actor,key])).rows[0];
 if(previous){
  if(previous.fingerprint!==fingerprint||previous.staff_id!==staff||previous.action!==action)throw conflict();
  return {session:checkedRow(previous.after_state,co,staff),replayed:true};
 }
 await lockStaff(c,co,staff);
 const now=await clockNow(c);
 const change=await apply(now);
 const after=checkedRow(change.after,co,staff);
 const before=change.before?checkedRow(change.before,co,staff):null;
 await c.query(`INSERT INTO public.staff_attendance_events(company_id,actor_id,staff_id,session_id,command_id,action,fingerprint,reason,before_state,after_state,recorded_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11)`,[co,actor,staff,after.id,key,action,fingerprint,change.reason??null,before?JSON.stringify(before):null,JSON.stringify(after),now]);
 return {session:after,replayed:false};
}

