// Behavioral reference: Titan-Zero-Field-Service-Workforce/apps/web/lib/dispatch/capacity.ts
// e74cfa4523de1fc33fa7c7b867cc90accecc2923; native projection, no copied implementation.
// Scheduled demand only: not staff capacity, actual effort or authority to assign.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validId=v=>typeof v==='string'&&uuid.test(v);
const active=new Set(['scheduled','arrived','in_progress']);
const terminal=new Set(['completed','cancelled']);
export function jobWorkload(companyId,jobId,visits){
 if(!validId(companyId)||!validId(jobId)||!Array.isArray(visits))throw TypeError('Invalid workload scope');
 const seen=new Set(),staff=new Set();
 let assignedVisits=0,unassignedVisits=0,assignedMs=0,unassignedMs=0,invalidIntervals=0;
 for(const v of visits){
  if(!v||v.companyId!==companyId||v.workOrderId!==jobId||!validId(v.id)||seen.has(v.id.toLowerCase()))throw Error('Invalid workload visit scope');
  seen.add(v.id.toLowerCase());
  if(terminal.has(v.status))continue;
  if(!active.has(v.status)||!(v.assignedUserId===null||validId(v.assignedUserId)))throw Error('Invalid workload visit state');
  const assigned=v.assignedUserId!==null;
  if(assigned){assignedVisits++;staff.add(v.assignedUserId.toLowerCase());}else unassignedVisits++;
  const start=v.scheduledStart,end=v.scheduledEnd;
  const ms=start instanceof Date&&end instanceof Date?end.getTime()-start.getTime():NaN;
  if(!Number.isSafeInteger(ms)||ms<=0){invalidIntervals++;continue;}
  if(assigned)assignedMs+=ms;else unassignedMs+=ms;
 }
 const totalMs=assignedMs+unassignedMs;
 if(!Number.isSafeInteger(totalMs))throw Error('Workload duration exceeds supported range');
 return Object.freeze({assignedVisits,unassignedVisits,assignedStaffCount:staff.size,invalidIntervals,
  assignedScheduledMinutes:invalidIntervals?null:assignedMs/60000,
  unassignedScheduledMinutes:invalidIntervals?null:unassignedMs/60000,
  totalScheduledMinutes:invalidIntervals?null:totalMs/60000});
}
