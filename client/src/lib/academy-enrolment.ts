import { eligibleStaff, type Staff } from "./business-job-form.ts";
import type { LearnerScope } from "./academy-scope.ts";

export const academyManager = (role: unknown) => role === "owner" || role === "admin";
export type EnrollmentState = "idle" | "pending" | "unknown";
export type EnrollmentOutcome = "active" | "refused" | "unknown";

export function enrollmentSelection(rows: unknown, learnerId: string, courseId: string, scope: LearnerScope, fresh: boolean): { learnerId: string } {
  if (!academyManager(scope.role) || !fresh || !/^[a-z][a-z0-9_-]{0,63}$/.test(courseId) || courseId === "handyman" || !Array.isArray(rows) || rows.length > 100) throw Error("Select current eligible staff and course.");
  const staff: Staff[] = eligibleStaff(rows, scope.companyId);
  if (!staff.some(s => s.id === learnerId)) throw Error("Select current eligible staff and course.");
  return { learnerId };
}
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
export function enrollmentReceipt(body: unknown, courseId: string, learnerId: string): boolean {
  if (!record(body) || Object.keys(body).length !== 1 || !record(body.data)) return false;
  const r = body.data;
  return Object.keys(r).length === 3 && r.courseId === courseId && r.learnerId === learnerId && r.status === "ACTIVE";
}
export async function submitEnrollment(input:{courseId:string;learnerId:string;captured:string;currentHeader:()=>string|null;signal:AbortSignal;request:typeof fetch}): Promise<EnrollmentOutcome> {
  if(input.signal.aborted||input.currentHeader()!==input.captured)throw Error("Academy workspace changed");
  const r=await input.request("/api/academy/courses/"+encodeURIComponent(input.courseId)+"/enrolments",{method:"POST",headers:{Authorization:input.captured,"Content-Type":"application/json"},credentials:"omit",cache:"no-store",redirect:"error",body:JSON.stringify({learnerId:input.learnerId}),signal:input.signal});
  let result:EnrollmentOutcome="unknown";
  if(r.status===200)result=enrollmentReceipt(await r.json(),input.courseId,input.learnerId)?"active":"unknown";
  else if([400,401,403,409].includes(r.status))result="refused";
  return input.signal.aborted||input.currentHeader()!==input.captured?"unknown":result;
}
// No tokens or learner/course data are retained here. The guard survives
// view changes in this browser runtime, not a full page/browser restart.
export function createEnrollmentGuard(){
  const states=new Map<string,"pending"|"unknown">(),listeners=new Set<()=>void>();
  const key=(s:LearnerScope)=>JSON.stringify([s.companyId,s.actorId]);
  const changed=()=>{for(const l of listeners)l();};
  return {
    subscribe(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};},
    status(s:LearnerScope):EnrollmentState{return states.get(key(s))??"idle";},
    begin(s:LearnerScope){if(!academyManager(s.role)||states.has(key(s)))return false;states.set(key(s),"pending");changed();return true;},
    finish(s:LearnerScope,outcome:EnrollmentOutcome){const k=key(s);if(states.get(k)!=="pending")return;if(outcome==="unknown")states.set(k,"unknown");else states.delete(k);changed();},
    acknowledge(s:LearnerScope){const k=key(s);if(!academyManager(s.role)||states.get(k)!=="unknown")return false;states.delete(k);changed();return true;}
  };
}
export const academyEnrollmentGuard=createEnrollmentGuard();
