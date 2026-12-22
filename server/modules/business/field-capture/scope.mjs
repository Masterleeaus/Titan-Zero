import {ids,uuid} from './validation.mjs';
import {BusinessHttpError} from '../business-http.mjs';
export function conflict(){throw new BusinessHttpError(409,'Capture changed or conflicts. Reload and review.');}
export async function job(c,co,j,lock=false){ids(co,j);const rows=(await c.query('SELECT id,company_id AS "companyId" FROM public.work_orders WHERE company_id=$1 AND id=$2'+(lock?' FOR UPDATE':''),[co,j])).rows;if(rows.length>1||rows.some(r=>r.id!==j||r.companyId!==co))throw Error('Job scope mismatch');return rows[0]??null;}
export async function visitBelongs(c,co,j,v){ids(co,j,v);const rows=(await c.query('SELECT id FROM public.visits WHERE company_id=$1 AND work_order_id=$2 AND id=$3',[co,j,v])).rows;return rows.length===1&&rows[0].id===v;}
export function scoped(r,co,j){if(r&&(!uuid(r.id)||r.companyId!==co||r.jobId!==j))throw Error('Capture scope mismatch');return r??null;}
export async function audit(c,co,actor,kind,id){ids(co,id);await c.query('SELECT public.business_append_field_capture_audit($1,$2,$3,$4)',[co,actor,kind,id]);}
