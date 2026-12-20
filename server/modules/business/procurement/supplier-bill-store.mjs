import {requireIds,page,cleanText,cents,dateOnly,billStatuses} from './validation.mjs';
import {one,conflict,resultPage} from './repository-common.mjs';
import {billReview} from './bill-reconciliation.mjs';
const columns='id,company_id AS "companyId",purchase_order_id AS "purchaseOrderId",supplier_name AS "supplierName",bill_number AS "billNumber",amount_cents AS "amountCents",due_date::text AS "dueDate",status';
const orderColumns='id,company_id AS "companyId",supplier_name AS "supplierName",total_cents AS "totalCents",status';
export async function listSupplierBills(client,companyId,input={}){
 requireIds(companyId);const {search,limit,offset}=page(input);
 const out=resultPage((await client.query('SELECT '+columns+' FROM public.supplier_bills WHERE company_id=$1 AND (strpos(lower(supplier_name),lower($2))>0 OR strpos(lower(coalesce(bill_number,\'\')),lower($2))>0) ORDER BY received_at DESC,id LIMIT $3 OFFSET $4',[companyId,search,limit+1,offset])).rows,companyId,input);
 const rows=[];for(const bill of out.rows){
  if(!billStatuses.includes(bill.status))throw Error('Invalid bill status');
  const order=bill.purchaseOrderId?await one(client,'SELECT '+orderColumns+' FROM public.purchase_orders WHERE company_id=$1 AND id=$2',[companyId,bill.purchaseOrderId],companyId):null;
  rows.push({...bill,review:billReview(bill,order)});
 }return {...out,rows};
}
export async function recordSupplierBill(client,companyId,actorId,input){
 requireIds(companyId,input.id);
 const purchaseOrderId=input.purchaseOrderId??null;
 if(purchaseOrderId!==null)requireIds(purchaseOrderId);
 const row=await one(client,'SELECT '+columns+' FROM public.procurement_record_supplier_bill($1,$2,$3,$4,$5,$6,$7,$8)',
  [companyId,actorId,input.id,purchaseOrderId,cleanText(input.supplierName,200),cleanText(input.billNumber,100),cents(input.amountCents),dateOnly(input.dueDate)],companyId);
 if(!row)conflict();return row;
}
