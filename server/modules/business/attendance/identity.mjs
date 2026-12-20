import {denied} from './errors.mjs';
const roles=new Set(['owner','admin','member']);
export function actorId(value){
 if(typeof value!=='string'||!value||value.length>255||value.trim()!==value||/\s/.test(value))throw denied();
 return value;
}
export const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
export async function attendanceIdentity(c,co,actor,target=actor,manager=false){
 if(!uuid(co))throw denied();
 actorId(actor);actorId(target);
 const role=(await c.query('SELECT public.business_actor_role($1,$2) AS role',[co,actor])).rows[0]?.role;
 if(!roles.has(role)||(manager&&role==='member')||(!manager&&target!==actor))throw denied();
 if(target!==actor){
  const staff=(await c.query('SELECT public.business_actor_role($1,$2) AS role',[co,target])).rows[0]?.role;
  if(!roles.has(staff))throw denied();
 }
 return {companyId:co,actorId:actor,staffId:target,canManage:role!=='member'};
}

