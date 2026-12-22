import {z} from "zod";
const uid=z.string().uuid(),positive=z.number().int().positive(),value=z.union([z.string(),z.boolean(),z.number().int(),z.null()]);
export const categories=["regular","deep","bond","commercial"] as const,types=["text","choice","boolean","integer"] as const,decisions=["pending","approved","declined","site_review"] as const;
export const question=z.object({id:uid,label:z.string(),type:z.enum(types),required:z.boolean(),options:z.array(z.string()).max(20),condition:z.object({questionId:uid,equals:z.union([z.string(),z.boolean(),z.number().int()])}).nullable()});
export const config=z.object({name:z.string(),category:z.enum(categories),description:z.string(),questions:z.array(question).min(1).max(50),active:z.boolean()});
export const template=z.object({id:uid,companyId:uid,templateId:uid,version:positive,actorId:z.string(),config,createdAt:z.string()});
export const assessment=z.object({id:uid,companyId:uid,jobId:uid,version:positive,templateRevisionId:uid,actorId:z.string(),answers:z.record(z.string(),value),decision:z.enum(decisions),reason:z.string(),recordedAt:z.string(),visible:z.array(uid),missing:z.array(z.object({id:uid,label:z.string()})),complete:z.boolean(),template});
export const snapshot=z.object({companyId:uid,jobId:uid,jobStatus:z.enum(["draft","scheduled","in_progress","completed","cancelled"]),assessment:assessment.nullable(),gate:z.object({configured:z.boolean(),allowed:z.boolean(),reason:z.string().nullable()})});
const page=z.object({companyId:uid,offset:z.number().int().nonnegative(),limit:z.literal(30),hasMore:z.boolean()});
export const templatePage=page.extend({rows:z.array(template).max(30)}),historyPage=page.extend({jobId:uid,rows:z.array(assessment).max(30)});
export type Scope={companyId:string;actorId:string;jobId:string};export type Question=z.infer<typeof question>;export type Config=z.infer<typeof config>;export type Template=z.infer<typeof template>;export type Assessment=z.infer<typeof assessment>;export type Snapshot=z.infer<typeof snapshot>;export type Answers=Record<string,z.infer<typeof value>>;export type Decision=typeof decisions[number];
export function checkTemplate(r:Template,s:Scope){if(r.companyId!==s.companyId)throw Error("Template scope changed");return r;}
export function checkAssessment(r:Assessment,s:Scope){if(r.companyId!==s.companyId||r.jobId!==s.jobId||r.templateRevisionId!==r.template.id)throw Error("Assessment scope changed");checkTemplate(r.template,s);return r;}
