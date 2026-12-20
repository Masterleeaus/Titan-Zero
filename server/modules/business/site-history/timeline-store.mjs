import {paging,id} from './validation.mjs';
import {property} from './scope.mjs';
export async function readTimeline(c,co,pid,input={}){
 if(!await property(c,co,pid))return null;const {limit,offset}=paging(input);
 const rows=(await c.query(`WITH events AS (
 SELECT id,company_id AS "companyId",property_id AS "propertyId",'job' AS kind,title AS label,status AS detail,created_at AS at,id AS "linkId" FROM public.work_orders WHERE company_id=$1 AND property_id=$2
 UNION ALL SELECT v.id,v.company_id,j.property_id,'visit',j.title,v.status,coalesce(v.completed_at,v.arrived_at,v.created_at),j.id FROM public.visits v JOIN public.work_orders j ON j.company_id=v.company_id AND j.id=v.work_order_id WHERE v.company_id=$1 AND j.property_id=$2
 UNION ALL SELECT e.id,e.company_id,e.property_id,'quote','Quote',e.status,e.created_at,e.id FROM public.estimates e WHERE e.company_id=$1 AND e.property_id=$2
 UNION ALL SELECT i.id,i.company_id,j.property_id,'invoice','Service invoice',i.status,coalesce(i.issued_at,i.created_at),i.id FROM public.service_invoices i JOIN public.work_orders j ON j.company_id=i.company_id AND j.id=i.work_order_id WHERE i.company_id=$1 AND j.property_id=$2
 UNION ALL SELECT o.id,o.company_id,o.property_id,o.kind,coalesce(o.area,'Site note'),o.body,o.created_at,NULL::uuid FROM public.property_site_observations o WHERE o.company_id=$1 AND o.property_id=$2
 UNION ALL SELECT e.id,e.company_id,e.property_id,'issue',p.title,e.action||': '||e.status,e.created_at,NULL::uuid FROM public.property_issue_events e JOIN public.property_issues p ON p.company_id=e.company_id AND p.id=e.issue_id AND p.property_id=e.property_id WHERE e.company_id=$1 AND e.property_id=$2
 ) SELECT * FROM events ORDER BY at DESC,kind,id LIMIT $3 OFFSET $4`,[co,pid,limit+1,offset])).rows;
 if(rows.length>limit+1)throw Error('Timeline limit');const seen=new Set();for(const r of rows){const key=r.kind+':'+r.id;if(r.companyId!==co||r.propertyId!==pid||!id(r.id)||seen.has(key))throw Error('Timeline scope mismatch');seen.add(key);}
 return {companyId:co,propertyId:pid,limit,offset,hasMore:rows.length>limit,rows:rows.slice(0,limit)};
}
