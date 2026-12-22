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
const native=(d,routine,args)=>{assert.equal(d.calls.length,1);assert.match(d.calls[0].sql,new RegExp('FROM public[.]'+routine+'[(]'));assert.deepEqual(d.calls[0].args,args);};
test('inventory is bounded, scoped, and rejects unexpected tenant records',async()=>{
 const d=db([stock,{...stock,id:L}]);const p=await listInventory(d,A,{limit:1,search:'cloth'});
 assert.equal(p.hasMore,true);assert.equal(p.rows.length,1);assert.equal(p.rows[0].reorder.purchaseAuthorized,false);
 assert.deepEqual(d.calls[0].args,[A,'cloth',2,0]);
 await assert.rejects(listInventory(db([{...stock,companyId:B}]),A),/scope mismatch/);
});
test('stock creation and count bind scoped actor, normalized quantities and revision',async()=>{
 const d=db([stock]);assert.equal((await createInventory(d,A,'alice',stock)).id,I);
 native(d,'procurement_create_inventory',[A,'alice',I,'Cloth','C1','each',null,'1.125','2.000']);
 const counted=db([{...stock,quantity:'3.000'}]);await recordStockCount(counted,A,'alice',{id:I,quantity:'3',revision});
 native(counted,'procurement_record_stock_count',[A,'alice',I,'3.000',revision]);
 await assert.rejects(recordStockCount(db([]),A,'alice',{id:I,quantity:'3',revision}),{status:409});
});
test('buy list requires parent; changes only call the fixed native command',async()=>{
 const read=db([job],[material],[{...stock,demand:'2.250'}]);const p=await listJobMaterials(read,A,J);
 assert.equal(p.rows[0].availability.shortfall,'1.125');
 assert.ok(read.calls.every(x=>x.sql.startsWith('SELECT')));
 assert.equal(await listJobMaterials(db([]),A,J),null);
 const changed=db([{...material,status:'on_truck'}]);await recordJobMaterialStatus(changed,A,'alice',{id:L,jobId:J,status:'on_truck',revision});
 native(changed,'procurement_record_material_status',[A,'alice',J,L,'on_truck',revision]);
 await assert.rejects(recordJobMaterialStatus(db(),A,'alice',{id:L,jobId:J,status:'paid',revision}),/Invalid material status/);
});
test('purchase mutations only call draft and cancel commands',async()=>{
 const d=db([order]);await createPurchaseDraft(d,A,'alice',{id:O,supplierName:'Supply'});
 native(d,'procurement_create_purchase_draft',[A,'alice',O,'Supply',null]);
 const cancel=db([{...order,status:'cancelled'}]);await cancelPurchaseDraft(cancel,A,'alice',{id:O,revision});
 native(cancel,'procurement_cancel_purchase_draft',[A,'alice',O,revision]);
 await assert.rejects(cancelPurchaseDraft(db([]),A,'alice',{id:O,revision}),{status:409});
});
test('supplier bills only call the native reference recording command and payment stays advisory',async()=>{
 const d=db([bill]);await recordSupplierBill(d,A,'alice',bill);
 native(d,'procurement_record_supplier_bill',[A,'alice',L,null,'Supply','B-1',200,null]);
 await assert.rejects(recordSupplierBill(db([]),A,'alice',bill),{status:409});
 const listed=await listSupplierBills(db([bill]),A);assert.equal(listed.rows[0].review.paymentAuthorized,false);
});
test('material uses the fixed native receipt and refuses wrong-job or wrong-ID responses',async()=>{
 const d=db([{id:L,companyId:A,data:material}]);
 assert.deepEqual(await addJobMaterial(d,A,'alice',material),material);
 native(d,'procurement_add_material',[A,'alice',J,L,'Cloth','2.250','each',null,'C1']);
 await assert.rejects(addJobMaterial(db([{id:L,companyId:A,data:{...material,jobId:O}}]),A,'alice',material),{status:409});
 await assert.rejects(addJobMaterial(db([{id:L,companyId:B,data:material}]),A,'alice',material),/scope mismatch/);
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
