// Call inside an authorized withTenant transaction. Lock the job before any
// child read/write, and let errors roll back the entire transaction.
import {planVisitAssignment,planVisitTransition,planJobTransition} from './job-lifecycle.mjs';
import {unchangedBusinessRow} from './business-mutation-result.mjs';
import {draftCustomerCompletionSummary} from './job-completion-summary.mjs';
import {jobCompletionReadiness} from './job-completion-readiness.mjs';
import {jobWorkload} from './job-workload.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function ids(...v){if(v.some(x=>typeof x!=='string'||!UUID.test(x)))throw TypeError('Invalid identity');}
const vc='id,company_id AS "companyId",work_order_id AS "workOrderId",assigned_user_id AS "assignedUserId",status,scheduled_start AS "scheduledStart",scheduled_end AS "scheduledEnd",arrived_at AS "arrivedAt",completed_at AS "completedAt",tech_notes AS "techNotes"';
async function lockJob(c,co,j){
 return (await c.query('SELECT id,company_id AS "companyId",status,completed_at AS "completedAt",now() AS "transactionTime" FROM work_orders WHERE company_id=$1 AND id=$2 FOR UPDATE',[co,j])).rows[0]??null;
}
async function lockVisit(c,co,j,v){
 return (await c.query('SELECT '+vc+' FROM visits WHERE company_id=$1 AND work_order_id=$2 AND id=$3 FOR UPDATE',[co,j,v])).rows[0]??null;
}
function returned(result){if(result.rows.length!==1)throw Error('Expected one updated record');return result.rows[0];}
export async function createJobVisit(c,co,j,start,end){
 ids(co,j);
 if(!(start instanceof Date)||!(end instanceof Date)||!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||end<=start)throw TypeError('Invalid visit interval');
 const job=await lockJob(c,co,j);
 if(!job)return null;
 if(['completed','cancelled'].includes(job.status))throw Error('Job closed');
 return returned(await c.query('INSERT INTO visits(company_id,work_order_id,scheduled_start,scheduled_end) VALUES($1,$2,$3,$4) RETURNING '+vc,[co,j,start,end]));
}
export async function assignJobVisit(c,co,j,v,user){
 ids(co,j,v,user);
 const job=await lockJob(c,co,j);if(!job)return null;
 const visit=await lockVisit(c,co,j,v);if(!visit)return null;
 const active=(await c.query('SELECT public.business_staff_is_active($1,$2) AS active',[co,user])).rows[0]?.active===true;
 const plan=planVisitAssignment(co,job,visit,{companyId:co,userId:user,active});
 if(!plan)return unchangedBusinessRow(visit);
 // Different jobs have different parent locks. Serialize new assignments to the
 // same staff member inside the existing tenant transaction before reading conflicts.
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[co.toLowerCase()+':visit-assignment:'+user.toLowerCase()]);
 // Compare persisted timestamps in PostgreSQL (no JS precision loss); adjacent
 // visits are allowed. A completed/cancelled visit no longer reserves the slot.
 const busy=(await c.query("SELECT EXISTS (SELECT 1 FROM visits other JOIN visits target ON target.company_id=other.company_id WHERE target.company_id=$1 AND target.work_order_id=$2 AND target.id=$3 AND other.id<>target.id AND other.assigned_user_id=$4 AND other.status IN ('scheduled','arrived','in_progress') AND other.scheduled_start<target.scheduled_end AND other.scheduled_end>target.scheduled_start) AS conflict",[co,j,v,user])).rows[0]?.conflict;
 if(busy!==false)throw Error('Staff already assigned to overlapping visit');
 return returned(await c.query('UPDATE visits SET assigned_user_id=$4,updated_at=now() WHERE company_id=$1 AND work_order_id=$2 AND id=$3 RETURNING '+vc,[co,j,v,plan.assignedUserId]));
}
export async function changeJobVisit(c,co,j,v,next,completionNote=null){
 ids(co,j,v);
 if(completionNote!==null&&(next!=='completed'||typeof completionNote!=='string'||!completionNote.trim()||completionNote.length>4000))throw TypeError('Invalid completion note');
 const job=await lockJob(c,co,j);if(!job)return null;
 const visit=await lockVisit(c,co,j,v);if(!visit)return null;
 const plan=planVisitTransition(co,job,visit,next,job.transactionTime);
 if(!plan){
  // A same-state replay is a no-op only if explicitly submitted evidence agrees.
  if(completionNote!==null&&completionNote.trim()!==visit.techNotes)throw Error('Completion evidence replay conflict');
  return unchangedBusinessRow(visit);
 }
 return returned(await c.query('UPDATE visits SET status=$4,arrived_at=$5,completed_at=$6,tech_notes=$7,updated_at=now() WHERE company_id=$1 AND work_order_id=$2 AND id=$3 RETURNING '+vc,[co,j,v,plan.status,plan.arrivedAt??visit.arrivedAt,plan.completedAt??visit.completedAt,completionNote?.trim()??visit.techNotes]));
}
async function jobSnapshot(c,co,j,needsEvidence,pageOrder=false){
 const rows=(await c.query('SELECT '+vc+' FROM visits WHERE company_id=$1 AND work_order_id=$2 ORDER BY '+(pageOrder?'scheduled_start,id':'id')+' FOR UPDATE',[co,j])).rows;
 const snapshot={visits:rows,signoffs:[],criteria:[]};
 if(needsEvidence){
  snapshot.signoffs=(await c.query('SELECT s.id,s.company_id AS "companyId",s.visit_id AS "visitId",s.signer_name AS "signerName" FROM job_signoffs s JOIN visits v ON v.company_id=s.company_id AND v.id=s.visit_id WHERE v.company_id=$1 AND v.work_order_id=$2',[co,j])).rows;
  snapshot.criteria=(await c.query("SELECT c.disposition IS DISTINCT FROM 'optional' AS required,COALESCE(c.disposition IN ('ok','monitor','optional'),false) AS completed FROM visit_checklist_items c JOIN visits v ON v.company_id=c.company_id AND v.id=c.visit_id WHERE v.company_id=$1 AND v.work_order_id=$2 AND v.status<>'cancelled'",[co,j])).rows;
 }
 return snapshot;
}
const expectedBlockers=new Set(['Invalid job transition','Scheduled visit required','Active assigned visit required','Cancel outstanding visits first','Finish all visits and complete at least one','Completion evidence required','Required completion criteria outstanding']);
// A page is a bounded display projection, never the completion evidence snapshot.
// Use the same locked canonical lifecycle snapshot as the mutation; the mutation
// still rechecks everything on submission.
export async function getJobVisitPage(c,co,j,offset=0){
 ids(co,j);
 if(!Number.isSafeInteger(offset)||offset<0||offset>100000||offset%100!==0)throw TypeError('Invalid visit page');
 const job=await lockJob(c,co,j);if(!job)return null;
 const snapshot=await jobSnapshot(c,co,j,job.status==='in_progress',true);
 const actions=[];
 for(const next of ['scheduled','in_progress','completed','cancelled']){
  try{
   if(planJobTransition(co,job,next,job.transactionTime,snapshot))actions.push(next);
  }catch(error){
   if(!expectedBlockers.has(error?.message))throw error;
  }
 }
 const total=snapshot.visits.length;
 return {companyId:co,jobId:j,jobStatus:job.status,total,offset,rows:snapshot.visits.slice(offset,offset+100),actions,workload:jobWorkload(co,j,snapshot.visits)};
}
export async function changeWorkOrder(c,co,j,next){
 ids(co,j);
 const job=await lockJob(c,co,j);if(!job)return null;
 const snapshot=await jobSnapshot(c,co,j,next==='completed'&&job.status!==next);
 const plan=planJobTransition(co,job,next,job.transactionTime,snapshot);
 if(!plan){const {transactionTime,...row}=job;return unchangedBusinessRow(row);}
 return returned(await c.query('UPDATE work_orders SET status=$3,completed_at=$4,updated_at=now() WHERE company_id=$1 AND id=$2 RETURNING id,company_id AS "companyId",status,completed_at AS "completedAt"',[co,j,plan.status,plan.completedAt??job.completedAt]));
}

// Customer Management #801: same job/visit/evidence owner as the completion mutation.
// No caller-provided completion flags, staff notes or signoff identities leave this read.
export async function readCustomerJobCompletion(c,co,customer,j){
 ids(co,customer,j);
 const rows=(await c.query('SELECT id,company_id AS "companyId",client_id AS "clientId",status,completed_at AS "completedAt",now() AS "transactionTime" FROM work_orders WHERE company_id=$1 AND client_id=$2 AND id=$3 FOR UPDATE',[co,customer,j])).rows;
 if(!rows.length)return null;
 const job=rows[0];
 if(rows.length!==1||job.companyId!==co||job.clientId!==customer||job.id!==j||!['draft','scheduled','in_progress','completed','cancelled'].includes(job.status)||!(job.transactionTime instanceof Date)||!Number.isFinite(job.transactionTime.getTime()))throw Error('Invalid customer job snapshot');
 const base={companyId:co,clientId:customer,jobId:j,jobStatus:job.status,assessedAt:job.transactionTime.toISOString()};
 if(job.status!=='completed')return Object.freeze({...base,completion:'not_completed',summary:null});
 if(!(job.completedAt instanceof Date)||!Number.isFinite(job.completedAt.getTime())||job.completedAt>job.transactionTime)return Object.freeze({...base,completion:'unverified',summary:null});
 const snapshot=await jobSnapshot(c,co,j,true);
 try{
  const draft=draftCustomerCompletionSummary(co,job,snapshot);
  return Object.freeze({...base,completion:'verified',summary:draft});
 }catch(error){
  // Historical completion rows can lack required evidence. Never manufacture a customer claim.
  if(!['Finish all visits and complete at least one','Completion evidence required','Required completion criteria outstanding','Invalid visit completion time'].includes(error?.message))throw error;
  return Object.freeze({...base,completion:'unverified',summary:null});
 }
}

// #722: read one complete canonical job snapshot for an authorized review.
// The caller must acquire any quote lock before this job lock.
export async function readJobCompletionEvidence(c,co,j){
 ids(co,j);
 const job=await lockJob(c,co,j);
 if(!job)return null;
 if(job.id!==j||job.companyId!==co||!(job.transactionTime instanceof Date)||!Number.isFinite(job.transactionTime.getTime()))throw Error('Invalid completion job snapshot');
 const snapshot=await jobSnapshot(c,co,j,true);
 if(snapshot.visits.length>100)throw Error('Completion review exceeds supported visit count');
 const readiness=jobCompletionReadiness(co,job,snapshot,job.transactionTime);
 const completedVisitIds=snapshot.visits.filter(v=>v.status==='completed').map(v=>{
  ids(v.id);
  if(v.companyId!==co||v.workOrderId!==j)throw Error('Invalid completion visit scope');
  return v.id;
 }).sort();
 if(new Set(completedVisitIds).size!==completedVisitIds.length)throw Error('Duplicate completion visit');
 let summary=null, summaryState='not_completed';
 if(job.status==='completed'){
  summaryState='unverified';
  if(job.completedAt instanceof Date&&Number.isFinite(job.completedAt.getTime())&&job.completedAt<=job.transactionTime){
   try{summary=draftCustomerCompletionSummary(co,job,snapshot);summaryState='verified';}
   catch(error){
    if(!['Finish all visits and complete at least one','Completion evidence required','Required completion criteria outstanding','Invalid visit completion time'].includes(error?.message))throw error;
   }
  }
 }
 return {companyId:co,jobId:j,jobStatus:job.status,readiness,summary,summaryState,completedVisitIds};
}
