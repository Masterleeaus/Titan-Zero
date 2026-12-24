import {z} from "zod";
const uid=z.string().uuid(),currency=z.string().regex(/^[A-Z]{3}$/),integer=z.number().int().safe(),nonnegative=integer.min(0),money=nonnegative.nullable(),signed=integer.nullable(),stamp=z.string().datetime({offset:true});
export type Scope={companyId:string;actorId:string};
export const period=z.object({month:z.string().regex(/^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])$/),start:stamp,end:stamp,timezone:z.literal("UTC")});
const age=z.object({bucket:z.enum(["current","1_30","31_60","61_plus","due_date_unknown"]),count:nonnegative,balanceCents:money,invalidCount:nonnegative});
const financial=z.object({currency,issuedCount:nonnegative,issuedExTaxCents:money,issuedGrossCents:money,cohortPaidGrossCents:money,recordedReceiptCount:nonnegative,recordedReceiptGrossCents:money,invalidInvoiceCount:nonnegative,invalidReceiptCount:nonnegative,ageing:z.array(age).length(5),outstandingGrossCents:money});
const status=z.object({status:z.string(),count:nonnegative});
const staff=z.object({staffId:uid.nullable(),scheduledVisits:nonnegative,completedVisits:nonnegative,plannedMinutes:z.number().finite().min(0).nullable(),invalidIntervals:nonnegative});
export const monthly=z.object({companyId:uid,period,observedAt:stamp,financial:z.array(financial).max(256),operations:z.object({jobStatuses:z.array(status).max(5),quoteStatuses:z.array(status).max(5),visitStatuses:z.array(status).max(5),quoteTotal:nonnegative,approvedQuoteShare:z.number().min(0).max(1).nullable(),staff:z.array(staff).max(100),staffTruncated:z.boolean()}),basis:z.object({currencySeparated:z.literal(true),ageingIsCurrent:z.literal(true),recordedReceiptsAreSettlement:z.literal(false),periodClosed:z.literal(false),actualTimeVerified:z.literal(false)})});
const row=z.object({id:uid,companyId:uid});
export const contribution=row.extend({title:z.string(),currency:currency.nullable(),soldExTax:money,estimatedTotal:money,actualTotal:money,variance:signed,grossContribution:signed,billingReconciliationRequired:z.boolean(),costReconciliationRequired:z.boolean()});
export const receipt=row.extend({invoiceId:uid,currency,amountCents:nonnegative,method:z.string(),recordedAt:stamp,invoiceStatus:z.string(),reversed:z.boolean().optional(),reconciliationRequired:z.boolean(),settlementVerified:z.literal(false)});
export function pageSchema<T extends z.ZodType<{id:string;companyId:string}>>(schema:T){return z.object({companyId:uid,period,offset:nonnegative,limit:nonnegative,hasMore:z.boolean(),rows:z.array(schema).max(100),basis:z.string()});}
export type Monthly=z.infer<typeof monthly>;export type Contribution=z.infer<typeof contribution>;export type Receipt=z.infer<typeof receipt>;
export function verifiedScope<T extends {companyId:string;period:{month:string};rows?:Array<{companyId:string;id:string}>}>(data:T,scope:Scope,month:string):T{
 if(data.companyId!==scope.companyId||data.period.month!==month)throw Error("Report scope changed");
 const ids=new Set<string>();for(const r of data.rows??[]){if(r.companyId!==scope.companyId||ids.has(r.id))throw Error("Report record scope changed");ids.add(r.id);}return data;
}
