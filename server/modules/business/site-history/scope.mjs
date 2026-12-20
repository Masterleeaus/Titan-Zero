import {ids,id,paging} from './validation.mjs';
import {BusinessHttpError} from '../business-http.mjs';
export function conflict(){throw new BusinessHttpError(409,'Site record changed or conflicts. Reload and reconcile.');}
export async function property(client,co,pid,lock=false){
 ids(co,pid);const rows=(await client.query('SELECT id,company_id AS "companyId",client_id AS "clientId" FROM public.properties WHERE company_id=$1 AND id=$2'+(lock?' FOR UPDATE':''),[co,pid])).rows;
 if(rows.length>1||rows.some(r=>r.companyId!==co||r.id!==pid||!id(r.clientId)))throw Error('Site parent scope mismatch');return rows[0]??null;
}
export function scoped(rows,co,pid,max){if(!Array.isArray(rows)||rows.length>max)throw Error('Invalid site snapshot');const seen=new Set();for(const r of rows){if(r.companyId!==co||r.propertyId!==pid||!id(r.id)||seen.has(r.id))throw Error('Site row scope mismatch');seen.add(r.id);}return rows;}
export function page(rows,co,pid,input){const {offset,limit}=paging(input);scoped(rows,co,pid,limit+1);return {companyId:co,propertyId:pid,offset,limit,hasMore:rows.length>limit,rows:rows.slice(0,limit)};}
export async function linkedVisit(client,co,pid,vid){ids(co,pid,vid);const r=(await client.query('SELECT v.id FROM public.visits v JOIN public.work_orders j ON j.company_id=v.company_id AND j.id=v.work_order_id WHERE v.company_id=$1 AND j.property_id=$2 AND v.id=$3',[co,pid,vid])).rows;return r.length===1&&r[0].id===vid;}
export async function audit(client,co,actor,action,record){ids(co,record);await client.query('SELECT public.business_append_site_audit($1,$2,$3,$4)',[co,actor,action,record]);}
