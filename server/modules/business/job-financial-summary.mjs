// #878: tenant-authorized job financial projection and versioned manual cost evidence.
// This is not an invoice, inventory, payroll or payment writer.
const MAX=2147483647;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id=v=>typeof v==='string'&&UUID.test(v);
const currency=v=>typeof v==='string'&&/^[A-Z]{3}$/.test(v);
const cents=v=>Number.isSafeInteger(v)&&v>=0&&v<=MAX;
const buckets=['labour','materials','equipment','transport','overhead','other'];
const unknownCosts=()=>Object.fromEntries(buckets.map(b=>[b,null]));
const total=m=>Object.values(m).includes(null)?null:Object.values(m).reduce((a,b)=>a+b,0);
function costMap(value){
 if(!value||Object.getPrototypeOf(value)!==Object.prototype||Reflect.ownKeys(value).length!==buckets.length)throw TypeError('Invalid cost evidence');
 const result={};
 for(const b of buckets){
  const d=Object.getOwnPropertyDescriptor(value,b);
  if(!d||!Object.hasOwn(d,'value')||!(d.value===null||cents(d.value)))throw TypeError('Invalid cost evidence');
  result[b]=d.value;
 }
 if(Object.values(result).reduce((a,b)=>a+(b??0),0)>MAX)throw TypeError('Cost total exceeds limit');
 return result;
}
function ids(co,j){if(!id(co)||!id(j))throw TypeError('Invalid job identity');}
function validTotals(r){return r&&[r.subtotalCents,r.taxCents,r.totalCents].every(cents)&&r.subtotalCents+r.taxCents===r.totalCents;}
function ledgerAmount(v){if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,9})$/.test(v))return null;const n=Number(v);return cents(n)?n:null;}
const issued=new Set(['sent','partial','overdue','paid']);
const columns=['estimated','actual'].flatMap(p=>buckets.map(b=>p+'_'+b+'_cents'));
const mapSql=p=>'jsonb_build_object('+buckets.map(b=>"'"+b+"',a."+p+"_"+b+"_cents").join(',')+')';
// One statement gives a consistent snapshot of canonical quote, job, invoice,
// receipts and costs. Bounded quote candidate count; no unbounded receipt array.
const summarySql=`SELECT j.id,j.company_id AS "companyId",j.client_id AS "clientId",j.currency,j.total_cents AS "totalCents",
 COALESCE((SELECT jsonb_agg(to_jsonb(q)) FROM (SELECT e.id,e.client_id AS "clientId",e.currency,e.subtotal_cents AS "subtotalCents",e.tax_cents AS "taxCents",e.total_cents AS "totalCents" FROM estimates e WHERE e.company_id=j.company_id AND e.work_order_id=j.id AND e.status='approved' ORDER BY e.id LIMIT 2) q),'[]'::jsonb) AS quotes,
 CASE WHEN i.id IS NULL THEN NULL ELSE jsonb_build_object('id',i.id,'quoteId',i.quote_id,'clientId',i.client_id,'currency',i.currency,'status',i.status,'subtotalCents',i.subtotal_cents,'taxCents',i.tax_cents,'totalCents',i.total_cents,'paidCents',i.paid_cents) END AS invoice,
 (COALESCE((SELECT sum(p.amount_cents)::bigint FROM service_invoice_payments p WHERE p.company_id=j.company_id AND p.invoice_id=i.id),0)-COALESCE((SELECT sum(v.amount_cents)::bigint FROM service_invoice_payment_reversals v WHERE v.company_id=j.company_id AND v.invoice_id=i.id),0))::text AS "receiptTotal",
 EXISTS(SELECT 1 FROM service_invoice_payments p WHERE p.company_id=j.company_id AND p.invoice_id=i.id AND (p.currency<>i.currency OR p.amount_cents<=0)) AS "badReceipt",
 CASE WHEN a.version IS NULL THEN NULL ELSE jsonb_build_object('version',a.version,'currency',a.currency,'estimated',${mapSql('estimated')},'actual',${mapSql('actual')}) END AS assessment
 FROM work_orders j LEFT JOIN service_invoices i ON i.company_id=j.company_id AND i.work_order_id=j.id
 LEFT JOIN job_cost_assessments a ON a.company_id=j.company_id AND a.work_order_id=j.id
 WHERE j.company_id=$1 AND j.id=$2`;
export async function getJobFinancialSummary(client,co,j){
 ids(co,j);
 const row=(await client.query(summarySql,[co,j])).rows[0];
 if(!row)return null;
 if(row.companyId!==co||row.id!==j)throw Error('Job financial scope mismatch');
 const cur=currency(row.currency)?row.currency:null;
 const quotes=Array.isArray(row.quotes)?row.quotes:[];
 const q=quotes.length===1?quotes[0]:null;
 const quoteValid=!!(cur&&q&&id(q.id)&&q.clientId===row.clientId&&q.currency===cur&&validTotals(q)&&q.totalCents===row.totalCents);
 const soldExTax=quoteValid?q.subtotalCents:null;
 let billedExTax=cur?0:null,collectedGross=cur?0:null,billingReconciliationRequired=false;
 const i=row.invoice,receipts=ledgerAmount(row.receiptTotal);
 if(i!==null){
  const statusValid=(['draft','void'].includes(i.status)&&i.paidCents===0)||
    (i.status==='sent'&&i.paidCents===0&&i.totalCents>0)||
    (i.status==='partial'&&i.paidCents>0&&i.paidCents<i.totalCents)||
    (i.status==='overdue'&&i.paidCents<i.totalCents)||(i.status==='paid'&&i.paidCents===i.totalCents);
  const valid=quoteValid&&id(i.id)&&i.quoteId===q.id&&i.clientId===row.clientId&&i.currency===cur&&validTotals(i)&&
    i.subtotalCents===q.subtotalCents&&i.taxCents===q.taxCents&&i.totalCents===q.totalCents&&
    cents(i.paidCents)&&i.paidCents<=i.totalCents&&statusValid&&receipts===i.paidCents&&row.badReceipt===false;
  if(!valid){billingReconciliationRequired=true;billedExTax=null;collectedGross=null;}
  else{billedExTax=issued.has(i.status)?i.subtotalCents:0;collectedGross=issued.has(i.status)?receipts:0;}
 }else if(receipts!==0||row.badReceipt!==false){billingReconciliationRequired=true;billedExTax=null;collectedGross=null;}
 let estimated=unknownCosts(),actual=unknownCosts(),version=0,costReconciliationRequired=false;
 if(row.assessment!==null){
  const a=row.assessment;
  if(!cents(a.version)||a.version===0)throw Error('Invalid assessment version');
  version=a.version;
  if(!cur||a.currency!==cur)costReconciliationRequired=true;
  else{estimated=costMap(a.estimated);actual=costMap(a.actual);}
 }
 // Donor job-ledger.ts (Field Service Workforce e74cfa4): calculate variance per cost bucket.
 // Use native validated cost evidence; a missing estimate or actual never implies zero.
 const varianceByBucket=Object.fromEntries(buckets.map(b=>[b,estimated[b]===null||actual[b]===null?null:actual[b]-estimated[b]]));
 const estimatedTotal=total(estimated),actualTotal=total(actual);
 return {companyId:co,jobId:j,currency:cur,version,estimated,actual,varianceByBucket,estimatedTotal,actualTotal,
  soldExTax,billedExTax,collectedGross,variance:estimatedTotal===null||actualTotal===null?null:actualTotal-estimatedTotal,
  grossContribution:soldExTax===null||actualTotal===null?null:soldExTax-actualTotal,billingReconciliationRequired,costReconciliationRequired};
}
// Called by the existing businessHandler in its authorized tenant transaction.
// Lock the job first; one row per job and explicit version CAS prevent lost edits.
export async function saveJobCosts(client,co,j,input){
 ids(co,j);
 if(!input||!currency(input.currency)||!cents(input.expectedVersion)||input.expectedVersion===MAX)throw TypeError('Invalid cost assessment');
 const estimated=costMap(input.estimated),actual=costMap(input.actual);
 const job=(await client.query('SELECT currency FROM work_orders WHERE company_id=$1 AND id=$2 FOR UPDATE',[co,j])).rows[0];
 if(!job)return null;
 if(job.currency!==input.currency)return {conflict:true};
 const values=[co,j,input.currency,input.expectedVersion,...buckets.map(b=>estimated[b]),...buckets.map(b=>actual[b])];
 const placeholders=columns.map((_,i)=>'$'+(i+5));
 const sql=input.expectedVersion===0?
  'INSERT INTO job_cost_assessments(company_id,work_order_id,currency,version,'+columns.join(',')+') SELECT $1::uuid,$2::uuid,$3::text,1,'+placeholders.map(p=>p+'::integer').join(',')+' WHERE $4::integer=0 ON CONFLICT(company_id,work_order_id) DO NOTHING RETURNING version':
  'UPDATE job_cost_assessments SET version=version+1,updated_at=now(),'+columns.map((c,i)=>c+'='+placeholders[i]).join(',')+' WHERE company_id=$1 AND work_order_id=$2 AND currency=$3 AND version=$4 RETURNING version';
 const saved=await client.query(sql,values);
 if(saved.rows.length!==1)return {conflict:true};
 return getJobFinancialSummary(client,co,j);
}
