import {requireIds,page,cleanText,stamp,purchaseStatuses} from './validation.mjs';
import {one,conflict,resultPage} from './repository-common.mjs';
const columns='id,company_id AS "companyId",supplier_name AS "supplierName",status,total_cents AS "totalCents",notes,updated_at::text AS revision';
export async function listPurchaseOrders(client,companyId,input={}){
 requireIds(companyId);const {search,limit,offset}=page(input);
 const out=resultPage((await client.query('SELECT '+columns+' FROM public.purchase_orders WHERE company_id=$1 AND strpos(lower(supplier_name),lower($2))>0 ORDER BY updated_at DESC,id LIMIT $3 OFFSET $4',[companyId,search,limit+1,offset])).rows,companyId,input);
 for(const row of out.rows)if(!purchaseStatuses.includes(row.status))throw Error('Invalid purchase order');
 return out;
}
export async function createPurchaseDraft(client,companyId,actorId,input){
 requireIds(companyId,input.id);
 const row=await one(client,'SELECT '+columns+' FROM public.procurement_create_purchase_draft($1,$2,$3,$4,$5)',[companyId,actorId,input.id,cleanText(input.supplierName,200),cleanText(input.notes,1000,true)],companyId);
 if(!row)conflict();return row;
}
export async function cancelPurchaseDraft(client,companyId,actorId,input){
 requireIds(companyId,input.id);
 const row=await one(client,'SELECT '+columns+' FROM public.procurement_cancel_purchase_draft($1,$2,$3,$4)',[companyId,actorId,input.id,stamp(input.revision)],companyId);
 if(!row)conflict();return row;
}
