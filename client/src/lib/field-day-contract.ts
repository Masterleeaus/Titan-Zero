import {z} from "zod";
const uid=z.string().uuid(),stamp=z.string().datetime({offset:true}),minutes=z.number().finite().nonnegative(),count=z.number().int().nonnegative(),span=z.object({start:stamp,end:stamp,minutes});
const status=z.enum(["scheduled","arrived","in_progress","completed","cancelled"]);
const visit=z.object({id:uid,jobId:uid,companyId:uid,assignedUserId:uid,title:z.string(),status,jobStatus:z.enum(["draft","scheduled","in_progress","completed","cancelled"]),scheduledStart:stamp,scheduledEnd:stamp,arrivedAt:stamp.nullable(),completedAt:stamp.nullable(),scheduled:span.nullable(),recordedInterval:span.nullable(),evidenceIssue:z.boolean()});
const timeline=z.object({visitId:uid,jobId:uid,title:z.string(),kind:z.enum(["planned","arrival","completion"]),at:stamp,end:stamp.nullable(),status});
const group=z.object({jobId:uid,title:z.string(),visitIds:z.array(uid).max(200),completed:count,cancelled:count,plannedMinutes:minutes});
const pair=z.object({firstId:uid,secondId:uid,start:stamp,end:stamp,minutes});
const check=z.object({key:z.enum(["active_visits","past_scheduled","visit_evidence","schedule_overlap","attendance","activity","mileage","expense_receipts","offline_queue"]),state:z.enum(["clear","review","unknown"]),count:count.nullable()});
export const fieldDay=z.object({companyId:uid,actorId:z.string().min(1),window:z.object({date:z.string(),timezone:z.string(),start:stamp,end:stamp,minutes}),observedAt:stamp,visits:z.array(visit).max(200),nextVisitId:uid.nullable(),groups:z.array(group).max(200),timeline:z.array(timeline).max(600),schedule:z.object({coveredMinutes:minutes,summedMinutes:minutes,overlappingMinutes:minutes,gaps:z.array(span).max(200)}),recordedVisitMinutes:minutes,conflicts:z.object({count,pairs:z.array(pair).max(50),truncated:z.boolean()}),review:z.object({checks:z.array(check).length(9),dayState:z.enum(["future","past","current"]),visitReviewClear:z.boolean(),closureAuthorized:z.literal(false),dayClosed:z.literal(false),payrollVerified:z.literal(false)}),basis:z.object({scheduledIsActual:z.literal(false),recordedIsPayroll:z.literal(false),locationTracked:z.literal(false),completeDayLedger:z.literal(false)})});
export type Scope={companyId:string;actorId:string};export type FieldDay=z.infer<typeof fieldDay>;export type Visit=z.infer<typeof visit>;
export function verifyDay(d:FieldDay,s:Scope,date:string,zone:string){
 if(d.companyId!==s.companyId||d.actorId!==s.actorId||d.window.date!==date||d.window.timezone!==zone)throw Error("Day scope changed");
 const ids=new Set<string>();for(const v of d.visits){if(v.companyId!==s.companyId||v.assignedUserId!==s.actorId||ids.has(v.id))throw Error("Visit scope changed");ids.add(v.id);}
 if(d.nextVisitId&&!ids.has(d.nextVisitId)||d.timeline.some(t=>!ids.has(t.visitId))||d.groups.some(g=>g.visitIds.some(id=>!ids.has(id)))||d.conflicts.pairs.some(p=>!ids.has(p.firstId)||!ids.has(p.secondId)))throw Error("Day references changed");return d;
}
