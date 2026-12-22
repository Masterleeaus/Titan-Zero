import {ids,integer} from './validation.mjs';
import {validateTemplate} from './template-policy.mjs';
export const columns='id,company_id AS "companyId",service_id AS "serviceId",template_id AS "templateId",version,service_version AS "serviceVersion",actor_id AS "actorId",config,created_at AS "createdAt"';
export function checkedRow(row,co,serviceId,templateId){
 if(!row)return null;ids(row.id,row.companyId,row.serviceId,row.templateId);
 if(row.companyId!==co||row.serviceId!==serviceId||(templateId&&row.templateId!==templateId))throw Error('Scope revision mismatch');
 integer(row.version,1,2147483647);integer(row.serviceVersion,1,2147483647);
 return {...row,config:validateTemplate(row.config)};
}
export async function latestRevision(c,co,serviceId,templateId){ids(co,serviceId,templateId);const rows=(await c.query('SELECT '+columns+' FROM public.cleaning_scope_revisions WHERE company_id=$1 AND service_id=$2 AND template_id=$3 ORDER BY version DESC LIMIT 1',[co,serviceId,templateId])).rows;return checkedRow(rows[0],co,serviceId,templateId);}
export async function listRevisions(c,co,serviceId,offset=0){ids(co,serviceId);integer(offset,0,100000);
 const rows=(await c.query('SELECT * FROM (SELECT DISTINCT ON(template_id) '+columns+' FROM public.cleaning_scope_revisions WHERE company_id=$1 AND service_id=$2 ORDER BY template_id,version DESC) q ORDER BY "templateId" LIMIT 31 OFFSET $3',[co,serviceId,offset])).rows;
 if(rows.length>31)throw Error('Scope list limit');return {companyId:co,serviceId,offset,limit:30,hasMore:rows.length>30,rows:rows.slice(0,30).map(row=>checkedRow(row,co,serviceId))};
}
