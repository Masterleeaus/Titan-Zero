import {z} from "zod";
const uid=z.string().uuid(),stamp=z.string().datetime({offset:true}),base=z.object({companyId:uid,propertyId:uid}),row=base.extend({id:uid});
export type Scope={companyId:string;propertyId:string;actorId:string};
export const statuses=["open","monitoring","resolved","referred"] as const,severities=["minor","moderate","major","critical"] as const,conditions=["good","fair","poor","critical","not_assessed"] as const;
const severity=z.enum(severities),status=z.enum(statuses),condition=z.enum(conditions);
export const issue=row.extend({area:z.string(),itemKey:z.string(),title:z.string(),description:z.string().nullable(),status,severity,occurrenceCount:z.number().int().min(1),autoDetected:z.boolean(),firstNotedAt:stamp,lastNotedAt:stamp,resolvedAt:stamp.nullable(),resolvedNote:z.string().nullable(),revision:z.string()});
export const observation=row.extend({kind:z.enum(["note","condition"]),area:z.string().nullable(),condition:condition.nullable(),body:z.string(),pinned:z.boolean(),visitId:uid.nullable(),actorId:z.string(),createdAt:stamp});
export const trend=base.extend({area:z.string(),condition,body:z.string(),trend:z.array(z.object({condition,createdAt:stamp})).min(1).max(4)});
export const service=row.extend({title:z.string(),completedAt:stamp.nullable(),visitId:uid.nullable(),lastVisitAt:stamp.nullable(),invoiceId:uid.nullable(),invoiceStatus:z.string().nullable()});
export const timeline=row.extend({kind:z.enum(["job","visit","quote","invoice","note","condition","issue"]),label:z.string(),detail:z.string(),at:stamp,linkId:uid.nullable()});
export const recurring=base.extend({area:z.string(),itemKey:z.string(),title:z.string(),occurrences:z.number().int().min(2),fixNow:z.number().int().min(0),lastObservedAt:stamp,suggestedSeverity:severity,reviewOnly:z.literal(true),automaticActionAuthorized:z.literal(false)});
export type Issue=z.infer<typeof issue>;export type Observation=z.infer<typeof observation>;export type Trend=z.infer<typeof trend>;export type Service=z.infer<typeof service>;export type Timeline=z.infer<typeof timeline>;export type Recurring=z.infer<typeof recurring>;
export function pageSchema<T extends z.ZodType<{companyId:string;propertyId:string}>>(s:T){return base.extend({offset:z.number().int().min(0),limit:z.number().int().min(1).max(100),hasMore:z.boolean(),rows:z.array(s).max(100)});}
export function verifyScope<T extends {companyId:string;propertyId:string}>(r:T,s:Scope){if(r.companyId!==s.companyId||r.propertyId!==s.propertyId)throw Error("Site scope changed");return r;}
