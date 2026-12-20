import { z } from "zod";
const uuid=z.string().uuid();
const qty=z.string().regex(/^(?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,3})?$/);
const minor=z.number().int().min(0).max(2147483647);
const base=z.object({id:uuid,companyId:uuid});
export const stockRow=base.extend({name:z.string(),sku:z.string().nullable(),unitLabel:z.string().nullable(),storeSection:z.string().nullable(),quantity:qty,reorderLevel:qty,revision:z.string(),reorder:z.object({status:z.enum(["review_replenishment","sufficient_recorded_stock"]),shortfallToThreshold:qty,targetStock:z.null(),purchaseAuthorized:z.literal(false),automaticOrderAuthorized:z.literal(false)})});
export const jobRow=base.extend({title:z.string(),status:z.enum(["draft","scheduled","in_progress","completed","cancelled"])});
export const materialRow=base.extend({jobId:uuid,name:z.string(),quantity:qty,unitLabel:z.string().nullable(),storeSection:z.string().nullable(),sku:z.string().nullable(),status:z.enum(["needed","purchased","on_truck","not_needed"]),source:z.string(),sortOrder:z.number().int(),revision:z.string(),availability:z.object({status:z.enum(["unit_unconfirmed","ambiguous_match","no_matching_record","recorded_stock_sufficient","recorded_stock_shortfall"]),inventoryId:uuid.nullable(),available:qty.nullable(),shortfall:z.string().regex(/^\d+\.\d{3}$/).nullable(),reservationAuthorized:z.literal(false)})});
export const orderRow=base.extend({supplierName:z.string(),status:z.enum(["draft","sent","received","cancelled"]),totalCents:minor,notes:z.string().nullable(),revision:z.string()});
export const billRow=base.extend({supplierName:z.string(),billNumber:z.string().nullable(),amountCents:minor,dueDate:z.string().nullable(),purchaseOrderId:uuid.nullable(),status:z.enum(["received","matched","disputed","paid"]),review:z.object({reason:z.enum(["no_linked_purchase_order","linked_order_unavailable","supplier_mismatch","order_not_recorded_received","amount_mismatch","amount_agrees_currency_unverified"]),reviewOnly:z.literal(true),currencyVerified:z.literal(false),paymentVerified:z.literal(false),paymentAuthorized:z.literal(false)})});
export type StockRow=z.infer<typeof stockRow>;
export type JobRow=z.infer<typeof jobRow>;
export type MaterialRow=z.infer<typeof materialRow>;
export type OrderRow=z.infer<typeof orderRow>;
export type BillRow=z.infer<typeof billRow>;
export type Scope={companyId:string;actorId:string};
export type ProcurementPage<T>={companyId:string;limit:number;offset:number;hasMore:boolean;rows:T[]};
export function verifiedPage<T extends {id:string;companyId:string}>(value:unknown,schema:z.ZodType<T>,companyId:string,offset:number,limit:number):ProcurementPage<T>{
 const envelope=z.object({companyId:uuid,offset:z.number().int(),limit:z.number().int(),hasMore:z.boolean(),rows:z.array(schema).max(limit)}).parse(value);
 if(envelope.companyId!==companyId||envelope.offset!==offset||envelope.limit!==limit||envelope.rows.some(row=>row.companyId!==companyId)||new Set(envelope.rows.map(row=>row.id)).size!==envelope.rows.length)throw Error("Procurement response scope mismatch.");
 return envelope;
}
export function verifiedReceipt(value:unknown,companyId:string,id:string){
 const row=base.parse(value);
 if(row.companyId!==companyId||row.id!==id)throw Error("Procurement receipt scope mismatch.");
 return row;
}
