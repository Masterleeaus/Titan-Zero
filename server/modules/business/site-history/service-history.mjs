import {paging} from './validation.mjs';
import {property,page} from './scope.mjs';
// Actual completed work; current invoice status only (no payment verification).
export async function readServiceHistory(c,co,pid,input={}){
 if(!await property(c,co,pid))return null;const {limit,offset}=paging(input);
 const rows=(await c.query(`SELECT j.id,j.company_id AS "companyId",j.property_id AS "propertyId",j.title,j.completed_at AS "completedAt",v.id AS "visitId",v.completed_at AS "lastVisitAt",i.id AS "invoiceId",i.status AS "invoiceStatus"
 FROM public.work_orders j LEFT JOIN LATERAL(SELECT id,completed_at FROM public.visits WHERE company_id=j.company_id AND work_order_id=j.id AND status='completed' ORDER BY completed_at DESC NULLS LAST,id LIMIT 1) v ON true
 LEFT JOIN public.service_invoices i ON i.company_id=j.company_id AND i.work_order_id=j.id AND i.client_id=j.client_id
 WHERE j.company_id=$1 AND j.property_id=$2 AND j.status='completed' ORDER BY j.completed_at DESC NULLS LAST,j.id LIMIT $3 OFFSET $4`,[co,pid,limit+1,offset])).rows;return page(rows,co,pid,input);
}
