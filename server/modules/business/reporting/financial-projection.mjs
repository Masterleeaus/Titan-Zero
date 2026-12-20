// Donor invoice ageing and profitability projections. Separate currencies, current balance,
// issued cohort and recorded receipt period. Unknown or inconsistent evidence is never zero.
import {count,isCurrency,sum} from './integrity.mjs';
const statuses=new Set(['draft','sent','partial','overdue','paid','void']);
export const AGE_BUCKETS=['current','1_30','31_60','61_plus','due_date_unknown'];
export function financialProjection(invoiceGroups,receiptGroups,ageGroups){
 const seen=new Set();
 const currencies=new Map();
 function record(currency){if(!isCurrency(currency))throw Error('Invalid financial currency');if(!currencies.has(currency))currencies.set(currency,{currency,issuedCount:0,issuedExTaxCents:0,issuedGrossCents:0,cohortPaidGrossCents:0,recordedReceiptCount:0,recordedReceiptGrossCents:0,invalidInvoiceCount:0,invalidReceiptCount:0,ageing:AGE_BUCKETS.map(bucket=>({bucket,count:0,balanceCents:0,invalidCount:0}))});return currencies.get(currency);}
 for(const g of invoiceGroups){
  if(!statuses.has(g.status))throw Error('Invalid invoice status');
  const key='invoice:'+g.currency+':'+g.status;if(seen.has(key))throw Error('Duplicate report group');seen.add(key);
  const row=record(g.currency),n=count(g.count),bad=count(g.invalidCount);
  if(bad>n)throw Error('Invalid report count');
  row.invalidInvoiceCount=sum([row.invalidInvoiceCount,bad]);
  if(!['sent','partial','overdue','paid'].includes(g.status))continue;
  row.issuedCount=sum([row.issuedCount,n]);
  row.issuedExTaxCents=sum([row.issuedExTaxCents,count(g.subtotalCents)]);
  row.issuedGrossCents=sum([row.issuedGrossCents,count(g.totalCents)]);
  row.cohortPaidGrossCents=sum([row.cohortPaidGrossCents,count(g.paidCents)]);
 }
 for(const g of receiptGroups){
  const key='receipt:'+g.currency;if(seen.has(key))throw Error('Duplicate receipt group');seen.add(key);
  const row=record(g.currency);row.recordedReceiptCount=count(g.count);row.invalidReceiptCount=count(g.invalidCount);
  if(row.invalidReceiptCount>row.recordedReceiptCount)throw Error('Invalid receipt count');
  row.recordedReceiptGrossCents=count(g.amountCents);
 }
 for(const g of ageGroups){
  if(!AGE_BUCKETS.includes(g.bucket))throw Error('Unknown ageing bucket');const key='age:'+g.currency+':'+g.bucket;if(seen.has(key))throw Error('Duplicate ageing bucket');seen.add(key);
  const row=record(g.currency),a=row.ageing.find(x=>x.bucket===g.bucket);
  a.count=count(g.count);a.invalidCount=count(g.invalidCount);if(a.invalidCount>a.count)throw Error('Invalid ageing count');a.balanceCents=count(g.balanceCents);
  if(a.invalidCount)a.balanceCents=null;
 }
 for(const row of currencies.values()){
  if(row.invalidInvoiceCount||row.cohortPaidGrossCents>row.issuedGrossCents||row.issuedExTaxCents>row.issuedGrossCents){row.issuedExTaxCents=null;row.issuedGrossCents=null;row.cohortPaidGrossCents=null;}
  if(row.invalidReceiptCount)row.recordedReceiptGrossCents=null;
  row.outstandingGrossCents=row.ageing.some(x=>x.balanceCents===null)?null:sum(row.ageing.map(x=>x.balanceCents));
 }
 return [...currencies.values()].sort((a,b)=>a.currency.localeCompare(b.currency));
}
