import test from 'node:test';
import assert from 'node:assert/strict';
import {listInventory,createInventory,recordStockCount} from '../../server/modules/business/procurement/inventory-store.mjs';
import {listJobMaterials,addJobMaterial,recordJobMaterialStatus} from '../../server/modules/business/procurement/job-material-store.mjs';
import {createPurchaseDraft,cancelPurchaseDraft} from '../../server/modules/business/procurement/purchase-order-store.mjs';
import {listSupplierBills,recordSupplierBill} from '../../server/modules/business/procurement/supplier-bill-store.mjs';
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',I='33333333-3333-4333-8333-333333333333',J='44444444-4444-4444-8444-444444444444',L='55555555-5555-4555-8555-555555555555',O='66666666-6666-4666-8666-666666666666';
const revision='2026-12-19 07:00:00.123456+00';
const stock={id:I,companyId:A,name:'Cloth',sku:'C1',unitLabel:'each',storeSection:null,quantity:'1.125',reorderLevel:'2.000',revision};
const job={id:J,companyId:A,title:'Clean',status:'scheduled'};
const material={id:L,companyId:A,jobId:J,name:'Cloth',sku:'C1',unitLabel:'each',storeSection:null,quantity:'2.250',status:'needed',source:'manual',sortOrder:0,revision};
const order={id:O,companyId:A,supplierName:'Supply',status:'draft',notes:null,totalCents:0,revision};
const bill={id:L,companyId:A,supplierName:'Supply',billNumber:'B-1',amountCents:200,dueDate:null,purchaseOrderId:null,status:'received'};
function db(...responses){return {calls:[],async query(sql,args){this.calls.push({sql,args});if(!responses.length)throw Error('Unexpected SQL');return {rows:responses.shift()};}};}
const audit=(d,action,id)=>{assert.match(d.calls.at(-1).sql,/business_append_procurement_audit/);assert.deepEqual(d.calls.at(-1).args,[A,'alice',action,id]);};
test('inventory is bounded, scoped, and rejects unexpected tenant records',async()=>{
 const d=db([stock,{...stock,id:L}]);const p=await listInventory(d,A,{limit:1,search:'cloth'});
 assert.equal(p.hasMore,true);assert.equal(p.rows.length,1);assert.equal(p.rows[0].reorder.purchaseAuthorized,false);
 assert.deepEqual(d.calls[0].args,[A,'cloth',2,0]);
 await assert.rejects(listInventory(db([{...stock,companyId:B}]),A),/scope mismatch/);
});
test('stock creation receipts are idempotent; changed identity conflicts; counts use CAS',async()=>{
 const d=db([stock],[]);assert.equal((await createInventory(d,A,'alice',stock)).id,I);audit(d,'inventory.create',I);
 const replay=db([],[stock]);await createInventory(replay,A,'alice',stock);assert.equal(replay.calls.length,2);
 await assert.rejects(createInventory(db([],[{...stock,name:'Other'}]),A,'alice',stock),{status:409});
 const updated=db([{...stock,quantity:'3.000'}],[]);await recordStockCount(updated,A,'alice',{id:I,quantity:'3',revision});
 assert.match(updated.calls[0].sql,/updated_at=\$4::timestamptz/);audit(updated,'inventory.count',I);
 await assert.rejects(recordStockCount(db([]),A,'alice',{id:I,quantity:'3',revision}),{status:409});
});
test('buy list requires parent and bounded stock match; closed jobs cannot mutate',async()=>{
 const read=db([job],[material],[{...stock,demand:'2.250'}]);const p=await listJobMaterials(read,A,J);
 assert.equal(p.rows[0].availability.shortfall,'1.125');
 assert.ok(read.calls.every(x=>x.sql.startsWith('SELECT')));
 assert.equal(await listJobMaterials(db([]),A,J),null);
 const closed=db([{...job,status:'completed'}],[]);await assert.rejects(addJobMaterial(closed,A,'alice',material),{status:409});assert.equal(closed.calls.length,2);
 const created=db([job],[],[material],[]);await addJobMaterial(created,A,'alice',material);assert.match(created.calls[0].sql,/FOR UPDATE/);audit(created,'job_material.create',L);
 const changed=db([job],[{...material,status:'on_truck'}],[]);await recordJobMaterialStatus(changed,A,'alice',{id:L,jobId:J,status:'on_truck',revision});audit(changed,'job_material.status',L);
 assert.ok(changed.calls.every(x=>!x.sql.includes('UPDATE public.inventory_items')));
});
test('purchase drafts do not send, order or transfer funds; cancellation limited to draft',async()=>{
 const d=db([order],[]);await createPurchaseDraft(d,A,'alice',order);audit(d,'purchase_order.draft',O);
 const cancel=db([{...order,status:'cancelled'}],[]);await cancelPurchaseDraft(cancel,A,'alice',{id:O,revision});
 assert.match(cancel.calls[0].sql,/status='draft'/);audit(cancel,'purchase_order.cancel_draft',O);
 await assert.rejects(cancelPurchaseDraft(db([]),A,'alice',{id:O,revision}),{status:409});
});
test('supplier bill reference duplicates and mismatched suppliers fail closed',async()=>{
 const d=db([],[],[bill],[]);await recordSupplierBill(d,A,'alice',bill);assert.match(d.calls[0].sql,/pg_advisory_xact_lock/);audit(d,'supplier_bill.record',L);
 const replay=db([],[bill]);assert.equal((await recordSupplierBill(replay,A,'alice',bill)).id,L);assert.equal(replay.calls.length,2);
 await assert.rejects(recordSupplierBill(db([],[{...bill,id:I}]),A,'alice',bill),{status:409});
 await assert.rejects(recordSupplierBill(db([{...order,supplierName:'Other'}]),A,'alice',{...bill,purchaseOrderId:O}),{status:409});
 const listed=await listSupplierBills(db([bill]),A);assert.equal(listed.rows[0].review.paymentAuthorized,false);
});

test('exact material create receipt survives line progression and closed job; changed and legacy intent fail closed',async()=>{
 const intent=Object.fromEntries(['jobId','name','quantity','unitLabel','storeSection','sku'].map(k=>[k,material[k]]));
 const receipt={id:L,companyId:A,intent,response:material};
 for(const status of ['scheduled','completed','cancelled']){
  const replay=db([{...job,status}],[receipt]);
  assert.deepEqual(await addJobMaterial(replay,A,'alice',material),material);
  assert.equal(replay.calls.length,2);
  assert.ok(replay.calls.every(x=>x.sql.startsWith('SELECT')));
  await assert.rejects(addJobMaterial(db([{...job,status}],[receipt]),A,'alice',{...material,quantity:'3'}),{status:409});
 }
 await assert.rejects(addJobMaterial(db([job],[],[]),A,'alice',material),{status:409});
});
test('recorded stock covers combined canonical job demand beyond search and pagination',async()=>{
 const first={...material,quantity:'1.000'};
 const read=db([job],[first],[{...stock,demand:'2.000'}]);
 const p=await listJobMaterials(read,A,J,{search:'cloth',limit:1});
 assert.equal(p.rows[0].availability.status,'recorded_stock_shortfall');
 assert.equal(p.rows[0].availability.shortfall,'0.875');
 assert.equal(p.rows[0].availability.reservationAuthorized,false);
 assert.match(read.calls[2].sql,/SUM\(/);
 assert.ok(read.calls[2].args.includes(J));
});
