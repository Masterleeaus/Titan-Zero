import {z} from "zod";
const uid=z.string().uuid(),stamp=z.string().datetime({offset:true}),n=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const searchKinds=["all","customer","property","job","quote","invoice"] as const;
export const bucketKeys=["completed_unbilled","invoice_overdue","visit_past_scheduled","visit_unassigned","open_job_no_visit","quote_past_expiry","quote_expiring","invoice_draft"] as const;
export const activityKinds=["all","job_created","job_completed","quote_created","quote_sent","visit_arrived","visit_completed","invoice_created","invoice_issued","payment_recorded"] as const;
const base=z.object({companyId:uid,observedAt:stamp}),page=base.extend({offset:n,limit:z.literal(30),hasMore:z.boolean()}),record=z.object({companyId:uid,id:uid,title:z.string().max(300),linkKind:z.enum(["customer","job","quote","invoice"]),linkId:uid});
const searchRow=record.extend({kind:z.enum(["customer","property","job","quote","invoice"]),subtitle:z.string().max(300)});
const exceptionRow=record.extend({bucket:z.enum(bucketKeys),status:z.string(),at:stamp.nullable()});
const activityRow=record.extend({kind:z.enum(["job_created","job_completed","quote_created","quote_sent","visit_arrived","visit_completed","invoice_created","invoice_issued","payment_recorded"]),at:stamp});
export const searchPage=page.extend({kind:z.enum(searchKinds),rows:z.array(searchRow).max(30)});
export const exceptionSummary=base.extend({buckets:z.array(z.object({key:z.enum(bucketKeys),severity:z.enum(["high","review"]),count:n})).length(bucketKeys.length),countsMayOverlap:z.literal(true),automaticActionAuthorized:z.literal(false)});
export const exceptionPage=page.extend({bucket:z.enum(bucketKeys),rows:z.array(exceptionRow).max(30),automaticActionAuthorized:z.literal(false)});
export const activityPage=page.extend({kind:z.enum(activityKinds),days:z.union([z.literal(7),z.literal(14),z.literal(30)]),rows:z.array(activityRow).max(30),completeAuditHistory:z.literal(false),settlementVerified:z.literal(false)});
export type Scope={companyId:string;actorId:string};export type SearchKind=typeof searchKinds[number];export type Bucket=typeof bucketKeys[number];export type ActivityKind=typeof activityKinds[number];export type RecordRow=z.infer<typeof record>;export type SearchRow=z.infer<typeof searchRow>;export type ExceptionRow=z.infer<typeof exceptionRow>;export type ActivityRow=z.infer<typeof activityRow>;export type Summary=z.infer<typeof exceptionSummary>;
export function checkedScope<T extends {companyId:string}>(value:T,scope:Scope){if(value.companyId!==scope.companyId)throw Error("Operations scope changed");return value;}
export function checkedPage<T extends {companyId:string;offset:number;rows:RecordRow[]}>(value:T,scope:Scope,offset:number){checkedScope(value,scope);if(value.offset!==offset)throw Error("Page changed");for(const row of value.rows)checkedScope(row,scope);return value;}
