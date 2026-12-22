import {z} from "zod";
const uid=z.string().uuid(),stamp=z.string().datetime({offset:true}),n=z.number().int().nonnegative(),base=z.object({companyId:uid,jobId:uid}),row=base.extend({id:uid,actorId:z.string()});
export const actions=["snooze","dismiss","confirm","revise","resolve"] as const;
export const modes=["review","commitments","all"] as const;
export const note=row.extend({visitId:uid.nullable(),source:z.enum(["manual_note","manual_transcript"]),originalText:z.string().max(6000),consentConfirmed:z.literal(true),createdAt:stamp});
export const review=row.extend({captureId:uid,version:n.min(1),action:z.enum(actions),state:z.enum(["snoozed","dismissed","confirmed","resolved"]),title:z.string().nullable(),dueAt:stamp.nullable(),reason:z.string(),snoozedUntil:stamp.nullable(),recordedAt:stamp});
export const item=note.extend({review:review.nullable(),status:z.object({state:z.enum(["pending","snoozed","dismissed","confirmed","resolved"]),version:n,reviewDue:z.boolean(),commitmentOpen:z.boolean(),overdue:z.boolean(),automaticActionAuthorized:z.literal(false)}),candidates:z.array(z.object({excerpt:z.string().max(500),reviewRequired:z.literal(true),automaticActionAuthorized:z.literal(false)})).max(5)});
const page=base.extend({offset:n,limit:z.literal(30),hasMore:z.boolean()});
export const queue=page.extend({mode:z.enum(modes),observedAt:stamp,rows:z.array(item).max(30)}),detail=base.extend({observedAt:stamp,item}),history=page.extend({captureId:uid,rows:z.array(review).max(30)});
export type Scope={companyId:string;actorId:string;jobId:string};export type Note=z.infer<typeof note>;export type Review=z.infer<typeof review>;export type Item=z.infer<typeof item>;export type Action=typeof actions[number];export type Mode=typeof modes[number];
export type CaptureInput={id:string;source:Note["source"];originalText:string;visitId:string|null;consentConfirmed:true};
export type ReviewInput={id:string;expectedVersion:number;action:Action;reason:string;title:string|null;dueAt:string|null};
export function checkScope<T extends {companyId:string;jobId:string}>(r:T,s:Scope){if(r.companyId!==s.companyId||r.jobId!==s.jobId)throw Error("Capture scope changed");return r;}
export function checkItem(r:Item,s:Scope){checkScope(r,s);if(r.review&&(r.review.captureId!==r.id||r.review.version!==r.status.version))throw Error("Review changed");if(r.review)checkScope(r.review,s);return r;}
