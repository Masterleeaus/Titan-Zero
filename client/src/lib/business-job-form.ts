// UI eligibility hints only. The server rechecks membership, lifecycle and full evidence.
export const jobsPath = "/api/desk/business/jobs";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type Staff = { id: string; name: string; companyId: string; role: "owner" | "admin" | "member" };
export function staffSearchPath(search: string, offset = 0) {
  const term = search.trim();
  if (term.length > 100 || !Number.isInteger(offset) || offset < 0 || offset > 100000) throw new Error("Invalid staff search.");
  return "/api/desk/business/staff?search=" + encodeURIComponent(term) + "&limit=100&offset=" + offset;
}
export function eligibleStaff(rows: unknown, companyId: string): Staff[] {
  if (!Array.isArray(rows) || rows.some(s => !s || s.companyId !== companyId || typeof s.id !== "string" ||
    !UUID.test(s.id) || s.id !== s.id.toLowerCase() || typeof s.name !== "string" ||
    !["owner", "admin", "member"].includes(s.role)) || new Set(rows.map(s => s.id)).size !== rows.length) {
    throw new Error("Staff directory changed. Reload the current company.");
  }
  return rows;
}
export function selectedStaffAssignment(rows: Staff[], id: string) {
  if (!rows.some(s => s.id === id)) throw new Error("Select an active staff member from the current results.");
  return assignmentPayload(id);
}
export type JobStatus = "draft" | "scheduled" | "in_progress" | "completed" | "cancelled";
export type VisitStatus = "scheduled" | "arrived" | "in_progress" | "completed" | "cancelled";
export type Job = { id: string; companyId: string; clientId: string; propertyId: string | null; title: string; status: JobStatus; totalCents: number; currency: string | null; completedAt: string | null };
export type Visit = { id: string; companyId: string; workOrderId: string; assignedUserId: string | null; status: VisitStatus; scheduledStart: string; scheduledEnd: string; arrivedAt: string | null; completedAt: string | null; techNotes: string | null };
export function jobDetailPath(id: string) {
  if (!UUID.test(id)) throw new Error("Invalid job identifier");
  return jobsPath + "/" + id.toLowerCase();
}
export function verifiedJobDetail(value: unknown, companyId: string, id: string): Job {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Job details unavailable.");
  const row = value as Job;
  if (!UUID.test(companyId) || !UUID.test(id) || row.companyId !== companyId || row.id !== id.toLowerCase() ||
      typeof row.clientId !== "string" || !UUID.test(row.clientId) ||
      (row.propertyId !== null && (typeof row.propertyId !== "string" || !UUID.test(row.propertyId))) ||
      typeof row.title !== "string" || !["draft","scheduled","in_progress","completed","cancelled"].includes(row.status) ||
      !Number.isSafeInteger(row.totalCents) || row.totalCents < 0 ||
      (row.currency !== null && (typeof row.currency !== "string" || !/^[A-Z]{3}$/.test(row.currency))) ||
      (row.completedAt !== null && (typeof row.completedAt !== "string" || !Number.isFinite(Date.parse(row.completedAt))))) {
    throw new Error("Job details unavailable.");
  }
  return row;
}
export function jobPath(id: string, action: "status" | "visits") {
  if (!UUID.test(id)) throw new Error("Invalid job identifier");
  return jobsPath + "/" + id + "/" + action;
}
export function visitPath(job: string, visit: string, action: "assignment" | "status") {
  if (!UUID.test(visit)) throw new Error("Invalid visit identifier");
  return jobPath(job, "visits") + "/" + visit + "/" + action;
}
export function assignmentPayload(userId: string) {
  const id = userId.trim().toLowerCase();
  if (!UUID.test(id)) throw new Error("Enter a valid staff user ID.");
  return { userId: id };
}
export function visitInterval(start: string, end: string) {
  const a = new Date(start), b = new Date(end);
  if (!Number.isFinite(a.getTime()) || !Number.isFinite(b.getTime()) || b <= a) throw new Error("Choose a valid start and later end time.");
  return { start: a.toISOString(), end: b.toISOString() };
}
export function visitStatusPayload(status: Exclude<VisitStatus,"scheduled">, note = "") {
  if (!["arrived","in_progress","completed","cancelled"].includes(status)) throw new Error("Invalid visit status.");
  if (status === "completed") {
    const completionNote = note.trim();
    if (!completionNote || completionNote.length > 4000) throw new Error("Enter completion evidence (1–4000 characters).");
    return { status, completionNote };
  }
  return { status };
}
export const jobClosed = (status: JobStatus) => status === "completed" || status === "cancelled";
export function visitActions(job: JobStatus, visit: Pick<Visit,"status"|"assignedUserId">): Exclude<VisitStatus,"scheduled">[] {
  if (jobClosed(job) || visit.status === "completed" || visit.status === "cancelled") return [];
  // Keep the parent lifecycle reachable: schedule the job before arrival and
  // start the job before finishing its last active visit.
  if (job === "draft" || !visit.assignedUserId) return ["cancelled"];
  if (visit.status === "scheduled") return ["arrived","cancelled"];
  if (visit.status === "arrived") return ["in_progress","cancelled"];
  return visit.status === "in_progress" ? (job === "in_progress" ? ["completed","cancelled"] : ["cancelled"]) : [];
}
export function jobActions(job: JobStatus, visits: Pick<Visit,"status"|"assignedUserId">[], completeList = true): Exclude<JobStatus,"draft">[] {
  if (jobClosed(job) || !completeList) return [];
  const actions: Exclude<JobStatus,"draft">[] = [];
  const terminal = visits.every(v=>v.status==="completed"||v.status==="cancelled");
  const recordedActivity = (v: Pick<Visit,"status"|"assignedUserId">) => ["arrived","in_progress","completed"].includes(v.status) && typeof v.assignedUserId === "string" && UUID.test(v.assignedUserId);
  if (job==="draft" && visits.some(v=>v.status==="scheduled"||recordedActivity(v))) actions.push("scheduled");
  if (job==="scheduled" && visits.some(recordedActivity)) actions.push("in_progress");
  if (job==="in_progress" && terminal && visits.some(v=>v.status==="completed")) actions.push("completed");
  if (terminal) actions.push("cancelled");
  return actions;
}

// #1219: scheduled demand for the whole job, computed by the server across every visit page.
// It is planned effort only: not staff capacity, availability, actual time or permission to assign.
export type JobWorkload = {
  assignedVisits: number; unassignedVisits: number; assignedStaffCount: number; invalidIntervals: number;
  assignedScheduledMinutes: number | null; unassignedScheduledMinutes: number | null; totalScheduledMinutes: number | null;
};
const WORKLOAD_KEYS = ["assignedVisits","unassignedVisits","assignedStaffCount","invalidIntervals","assignedScheduledMinutes","unassignedScheduledMinutes","totalScheduledMinutes"] as const;
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const minutes = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER / 60000;
export function validJobWorkload(value: unknown, totalVisits: number): value is JobWorkload {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== WORKLOAD_KEYS.length ||
      WORKLOAD_KEYS.some(k => !Object.hasOwn(value, k))) return false;
  const w = value as Record<(typeof WORKLOAD_KEYS)[number], unknown>;
  if (![w.assignedVisits, w.unassignedVisits, w.assignedStaffCount, w.invalidIntervals].every(count)) return false;
  const assigned = w.assignedVisits as number, unassigned = w.unassignedVisits as number;
  const open = assigned + unassigned;
  if (open > totalVisits || (w.assignedStaffCount as number) > assigned || (assigned > 0) !== ((w.assignedStaffCount as number) > 0) ||
      (w.invalidIntervals as number) > open) return false;
  const times = [w.assignedScheduledMinutes, w.unassignedScheduledMinutes, w.totalScheduledMinutes];
  // Any missing or invalid open-visit interval makes every scheduled total unknown, never a partial zero.
  if ((w.invalidIntervals as number) > 0) return times.every(t => t === null);
  if (!times.every(minutes)) return false;
  const [a, u, t] = times as number[];
  return (a > 0) === (assigned > 0) && (u > 0) === (unassigned > 0) && Math.abs(a + u - t) <= 1e-6 * Math.max(1, t);
}
export function jobScheduledTime(value: number | null): string {
  if (value === null || !minutes(value)) return "Unknown";
  const whole = Math.round(value), h = Math.floor(whole / 60), m = whole % 60;
  if (value > 0 && whole === 0) return "Under 1 min";
  return h ? h + " h" + (m ? " " + m + " min" : "") : m + " min";
}

export type JobVisitPage = { companyId: string; jobId: string; jobStatus: JobStatus; total: number; offset: number; rows: Visit[]; actions: Exclude<JobStatus,"draft">[]; workload: JobWorkload };
export function jobVisitPagePath(id: string, offset = 0) {
  if (!UUID.test(id) || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000 || offset % 100 !== 0) throw new Error("Invalid visit page.");
  return jobsPath + "/" + id + "/visit-page?offset=" + offset;
}
export function validatedJobVisitPage(value: unknown, companyId: string, jobId: string, offset: number): JobVisitPage {
  const page = value as Partial<JobVisitPage> | null;
  if (!page || page.companyId !== companyId || page.jobId !== jobId || page.offset !== offset ||
      typeof page.total !== "number" || !Number.isSafeInteger(page.total) || page.total < 0 ||
      !["draft","scheduled","in_progress","completed","cancelled"].includes(page.jobStatus ?? "") ||
      !Array.isArray(page.rows) || page.rows.length !== Math.max(0, Math.min(100, page.total - offset)) ||
      page.rows.some(v => !v || v.companyId !== companyId || v.workOrderId !== jobId || typeof v.id !== "string" || !UUID.test(v.id) ||
        !["scheduled","arrived","in_progress","completed","cancelled"].includes(v.status)) ||
      new Set(page.rows.map(v => v.id)).size !== page.rows.length ||
      !Array.isArray(page.actions) || page.actions.some(a => !["scheduled","in_progress","completed","cancelled"].includes(a)) ||
      new Set(page.actions).size !== page.actions.length || !validJobWorkload(page.workload, page.total)) throw new Error("Visit page unavailable. Reload the job.");
  return page as JobVisitPage;
}

// The same typed operation supplies the request and the expected receipt.
// HTTP success and a matching tenant alone do not establish a committed change.
export type JobMutation =
  | { kind: "job-status"; jobId: string; body: { status: Exclude<JobStatus,"draft"> } }
  | { kind: "visit-status"; jobId: string; visitId: string; body: ReturnType<typeof visitStatusPayload> }
  | { kind: "visit-assignment"; jobId: string; visitId: string; body: ReturnType<typeof assignmentPayload> }
  | { kind: "visit-create"; jobId: string; body: ReturnType<typeof visitInterval> };
export function jobMutationRequest(op: JobMutation) {
  switch(op.kind) {
    case "job-status": return {method:"PATCH" as const,path:jobPath(op.jobId,"status"),body:op.body};
    case "visit-status": return {method:"PATCH" as const,path:visitPath(op.jobId,op.visitId,"status"),body:op.body};
    case "visit-assignment": return {method:"PATCH" as const,path:visitPath(op.jobId,op.visitId,"assignment"),body:op.body};
    case "visit-create": return {method:"POST" as const,path:jobPath(op.jobId,"visits"),body:op.body};
  }
}
const receiptTime = (value: unknown) => typeof value === "string" ? Date.parse(value) : NaN;
export function verifyJobMutationReceipt(value: unknown, companyId: string, op: JobMutation): void {
  const fail = () => { throw new Error("Job change could not be confirmed. Check the refreshed records before retrying."); };
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail();
  const row = value as Record<string, unknown>;
  if (row.companyId !== companyId || typeof row.id !== "string" || !UUID.test(row.id)) return fail();
  if (op.kind === "job-status") {
    if (row.id !== op.jobId || row.status !== op.body.status ||
        (op.body.status === "completed" && !Number.isFinite(receiptTime(row.completedAt)))) return fail();
    return;
  }
  if (row.workOrderId !== op.jobId) return fail();
  if (op.kind === "visit-create") {
    if (row.status !== "scheduled" || !Number.isFinite(receiptTime(row.scheduledStart)) ||
        !Number.isFinite(receiptTime(row.scheduledEnd)) || receiptTime(row.scheduledStart) !== receiptTime(op.body.start) ||
        receiptTime(row.scheduledEnd) !== receiptTime(op.body.end)) return fail();
    return;
  }
  if (row.id !== op.visitId) return fail();
  if (op.kind === "visit-assignment") {
    if (row.status !== "scheduled" || row.assignedUserId !== op.body.userId) return fail();
  } else if (row.status !== op.body.status ||
      (op.body.status === "arrived" && !Number.isFinite(receiptTime(row.arrivedAt))) ||
      (op.body.status === "completed" && (!op.body.completionNote || row.techNotes !== op.body.completionNote ||
        !Number.isFinite(receiptTime(row.completedAt))))) return fail();
}

export const jobCostBuckets = ["labour","materials","equipment","transport","overhead","other"] as const;
export type JobCostBucket = typeof jobCostBuckets[number];
export type JobCostMap<T> = Record<JobCostBucket,T>;
export type JobFinancialSummary = {
  companyId:string; jobId:string; currency:string|null; version:number;
  estimated:JobCostMap<number|null>; actual:JobCostMap<number|null>;
  /** #1219: actual minus estimate per bucket; null when either side is unknown. */
  varianceByBucket:JobCostMap<number|null>;
  estimatedTotal:number|null; actualTotal:number|null; soldExTax:number|null; billedExTax:number|null;
  collectedGross:number|null; variance:number|null; grossContribution:number|null;
  billingReconciliationRequired:boolean; costReconciliationRequired:boolean;
};
const jobCostMax=2147483647;
const validCost=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=jobCostMax;
const validCostCurrency=(v:unknown):v is string=>typeof v==="string"&&/^[A-Z]{3}$/.test(v);
const validCostMap=(value:unknown):value is JobCostMap<number|null>=>{
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==jobCostBuckets.length)return false;
  const row=value as Record<string,unknown>;
  return jobCostBuckets.every(b=>Object.hasOwn(row,b)&&(row[b]===null||validCost(row[b])))&&
    jobCostBuckets.reduce((n,b)=>n+(typeof row[b]==="number"?row[b]:0),0)<=jobCostMax;
};
const bucketVariance=(s:Pick<JobFinancialSummary,"estimated"|"actual">,b:JobCostBucket)=>s.estimated[b]===null||s.actual[b]===null?null:s.actual[b]-s.estimated[b];
const validVarianceMap=(value:unknown,s:Pick<JobFinancialSummary,"estimated"|"actual">)=>{
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==jobCostBuckets.length)return false;
  const row=value as Record<string,unknown>;
  return jobCostBuckets.every(b=>Object.hasOwn(row,b)&&row[b]===bucketVariance(s,b));
};
const costTotal=(map:JobCostMap<number|null>)=>jobCostBuckets.some(b=>map[b]===null)?null:jobCostBuckets.reduce((n,b)=>n+(map[b]??0),0);
export function jobFinancialPath(jobId:string){
  if(!UUID.test(jobId))throw Error("Invalid job identifier.");
  return jobsPath+"/"+jobId+"/financial-summary";
}
export function validatedJobFinancialSummary(value:unknown,companyId:string,jobId:string):JobFinancialSummary{
  const fail=()=>{throw Error("Job financial evidence could not be verified. Reload the job.");};
  if(!value||typeof value!=="object"||Array.isArray(value))return fail();
  const s=value as JobFinancialSummary;
  if(s.companyId!==companyId||s.jobId!==jobId||!(s.currency===null||validCostCurrency(s.currency))||
     !validCost(s.version)||!validCostMap(s.estimated)||!validCostMap(s.actual)||!validVarianceMap(s.varianceByBucket,s)||
     typeof s.billingReconciliationRequired!=="boolean"||typeof s.costReconciliationRequired!=="boolean"||
     ![s.estimatedTotal,s.actualTotal,s.soldExTax,s.billedExTax,s.collectedGross].every(v=>v===null||validCost(v))||
     s.estimatedTotal!==costTotal(s.estimated)||s.actualTotal!==costTotal(s.actual)||
     s.variance!==(s.estimatedTotal===null||s.actualTotal===null?null:s.actualTotal-s.estimatedTotal)||
     s.grossContribution!==(s.soldExTax===null||s.actualTotal===null?null:s.soldExTax-s.actualTotal)||
     (s.billingReconciliationRequired&&(s.billedExTax!==null||s.collectedGross!==null))||
     (s.costReconciliationRequired&&jobCostBuckets.some(b=>s.estimated[b]!==null||s.actual[b]!==null))||
     (s.currency===null&&[s.soldExTax,s.billedExTax,s.collectedGross,s.estimatedTotal,s.actualTotal].some(v=>v!==null)))return fail();
  return s;
}
export function jobCostInputs(map:JobCostMap<number|null>):JobCostMap<string>{
  return Object.fromEntries(jobCostBuckets.map(b=>[b,map[b]===null?"":((map[b]??0)/100).toFixed(2)])) as JobCostMap<string>;
}
export function costAssessmentPayload(summary:JobFinancialSummary,estimated:JobCostMap<string>,actual:JobCostMap<string>){
  if(!validCostCurrency(summary.currency)||summary.costReconciliationRequired||!validCost(summary.version)||summary.version===jobCostMax)
    throw Error("Job cost evidence is unavailable or requires reconciliation.");
  const parse=(map:JobCostMap<string>)=>{
    const out=Object.fromEntries(jobCostBuckets.map(b=>{
      const text=map[b].trim();
      if(text==="")return [b,null];
      const m=/^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(text);
      if(!m)throw Error("Enter non-negative amounts with up to two decimal places, or leave unknown costs blank.");
      return [b,Number(m[1])*100+Number((m[2]??"").padEnd(2,"0"))];
    })) as JobCostMap<number|null>;
    if(!validCostMap(out))throw Error("Cost amounts exceed the supported limit.");
    return out;
  };
  return {currency:summary.currency,expectedVersion:summary.version,estimated:parse(estimated),actual:parse(actual)};
}
export function verifiedCostAssessmentReceipt(value:unknown,summary:JobFinancialSummary,payload:ReturnType<typeof costAssessmentPayload>){
  const row=validatedJobFinancialSummary(value,summary.companyId,summary.jobId);
  if(row.currency!==payload.currency||row.version!==payload.expectedVersion+1||row.costReconciliationRequired||
    jobCostBuckets.some(b=>row.estimated[b]!==payload.estimated[b]||row.actual[b]!==payload.actual[b]))
    throw Error("Cost save could not be confirmed. Reload before retrying.");
  return row;
}
export function jobFinancialMoney(value:number|null,currency:string|null){
  if(value===null||!validCostCurrency(currency)||!Number.isSafeInteger(value)||Math.abs(value)>jobCostMax)return "Unknown";
  return (value<0?"−":"")+currency+" "+(Math.abs(value)/100).toFixed(2);
}
