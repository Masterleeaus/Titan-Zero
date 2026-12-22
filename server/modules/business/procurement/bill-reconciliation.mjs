import {requireIds,cents,purchaseStatuses,billStatuses} from './validation.mjs';
// Source patterns: donor materials receipt learning and supply receipt reconciliation.
// Existing records have no currency or verified payment evidence; never infer either.
export function billReview(bill,order){
 requireIds(bill.companyId,bill.id);cents(bill.amountCents);
 if(!billStatuses.includes(bill.status))throw Error('Invalid bill status');
 let reason='no_linked_purchase_order';
 if(order){
  requireIds(order.companyId,order.id);cents(order.totalCents);
  if(order.companyId!==bill.companyId||order.id!==bill.purchaseOrderId||!purchaseStatuses.includes(order.status))throw Error('Purchase order scope mismatch');
  const normalize=v=>typeof v==='string'?v.trim().toLowerCase():'';
  reason=normalize(order.supplierName)!==normalize(bill.supplierName)?'supplier_mismatch':
    order.status!=='received'?'order_not_recorded_received':
    order.totalCents!==bill.amountCents?'amount_mismatch':'amount_agrees_currency_unverified';
 }else if(bill.purchaseOrderId)reason='linked_order_unavailable';
 return Object.freeze({reason,reviewOnly:true,currencyVerified:false,paymentVerified:false,paymentAuthorized:false});
}
