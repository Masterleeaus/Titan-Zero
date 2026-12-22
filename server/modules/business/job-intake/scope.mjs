import {ids,uuid} from './validation.mjs';
import {BusinessHttpError} from '../business-http.mjs';
export const conflict=()=>{throw new BusinessHttpError(409,'Intake changed or conflicts. Reload and review.');};
export async function job(c,co,id,lock=false){
 ids(co,id);const rows=(await c.query('SELECT id,company_id AS "companyId",status FROM public.work_orders WHERE company_id=$1 AND id=$2'+(lock?' FOR UPDATE':''),[co,id])).rows;
 if(rows.length>1||rows.some(r=>r.companyId!==co||r.id!==id))throw Error('Job scope mismatch');return rows[0]??null;
}
export function scoped(row,co){if(row&&(!uuid(row.id)||row.companyId!==co))throw Error('Intake scope mismatch');return row??null;}
export async function audit(c,co,actor,kind,id){ids(co,id);await c.query('SELECT public.business_append_job_intake_audit($1,$2,$3,$4)',[co,actor,kind,id]);}
