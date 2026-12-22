import test from 'node:test';
import assert from 'node:assert/strict';
import {reorderPreview,materialAvailability} from '../../server/modules/business/procurement/stock-readiness.mjs';
import {billReview} from '../../server/modules/business/procurement/bill-reconciliation.mjs';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',I='33333333-3333-4333-8333-333333333333',L='44444444-4444-4444-8444-444444444444';
const stock={companyId:A,id:I,name:'Cloth',sku:'C1',unitLabel:'each',quantity:'1.125',reorderLevel:'2.000'};
const line={companyId:A,id:L,name:'Cloth',sku:'c1',unitLabel:'each',quantity:'2.250'};
test('replenishment uses exact recorded quantity; never creates a target or order',()=>{
 assert.deepEqual(reorderPreview(stock),{status:'review_replenishment',shortfallToThreshold:'0.875',targetStock:null,purchaseAuthorized:false,automaticOrderAuthorized:false});
 assert.equal(reorderPreview({...stock,quantity:'3'}).status,'sufficient_recorded_stock');
 assert.equal(reorderPreview({...stock,quantity:'2'}).status,'review_replenishment');
});
test('material matching requires matching unit and unique SKU/name; no allocation',()=>{
 assert.deepEqual(materialAvailability(line,[stock]),{status:'recorded_stock_shortfall',inventoryId:I,available:'1.125',shortfall:'1.125',reservationAuthorized:false});
 assert.equal(materialAvailability({...line,sku:null},[stock]).status,'recorded_stock_shortfall');
 assert.equal(materialAvailability({...line,unitLabel:'pack'},[stock]).status,'no_matching_record');
 assert.equal(materialAvailability({...line,unitLabel:null},[stock]).status,'unit_unconfirmed');
 assert.equal(materialAvailability({...line,sku:'unknown'},[stock]).status,'no_matching_record');
 assert.equal(materialAvailability(line,[stock,{...stock,id:L}]).status,'ambiguous_match');
 assert.throws(()=>materialAvailability(line,[{...stock,companyId:B}]),/scope mismatch/);
});
test('supplier reconciliation is advisory even with equal amounts and recorded received status',()=>{
 const bill={companyId:A,id:L,supplierName:'Clean Supplier',purchaseOrderId:I,amountCents:2000,status:'received'};
 const order={companyId:A,id:I,supplierName:'clean supplier',totalCents:2000,status:'received'};
 assert.deepEqual(billReview(bill,order),{reason:'amount_agrees_currency_unverified',reviewOnly:true,currencyVerified:false,paymentVerified:false,paymentAuthorized:false});
 assert.equal(billReview(bill,{...order,totalCents:2001}).reason,'amount_mismatch');
 assert.equal(billReview(bill,{...order,status:'draft'}).reason,'order_not_recorded_received');
 assert.equal(billReview(bill,{...order,supplierName:'Other'}).reason,'supplier_mismatch');
 assert.equal(billReview(bill,null).reason,'linked_order_unavailable');
 assert.throws(()=>billReview(bill,{...order,companyId:B}),/scope mismatch/);
});
