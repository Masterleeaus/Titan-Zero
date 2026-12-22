import {ids,integer,pick,decisions,text} from './validation.mjs';
import {scoped,job} from './scope.mjs';
import {readTemplate} from './template-store.mjs';
import {evaluateAnswers} from './answer-policy.mjs';
import {gate} from './decision-policy.mjs';
export const cols='id,company_id AS "companyId",job_id AS "jobId",version,template_revision_id AS "templateRevisionId",actor_id AS "actorId",answers,decision,reason,recorded_at AS "recordedAt"';
export async function checkedAssessment(c,co,j,row){
 const v=scoped(row,co);if(!v)return null;if(v.jobId!==j)throw Error('Job intake scope mismatch');ids(v.templateRevisionId);integer(v.version,1,2147483647);pick(v.decision,decisions);text(v.reason,2000);
 const template=await readTemplate(c,co,v.templateRevisionId);if(!template)throw Error('Intake template unavailable');
 const evaluated=evaluateAnswers(template.config,v.answers);return {...v,answers:evaluated.answers,visible:evaluated.visible,missing:evaluated.missing,complete:evaluated.complete,template};
}
export async function latestAssessment(c,co,j){ids(co,j);return checkedAssessment(c,co,j,(await c.query('SELECT '+cols+' FROM public.job_intake_assessments WHERE company_id=$1 AND job_id=$2 ORDER BY version DESC LIMIT 1',[co,j])).rows[0]);}
export async function readJobIntake(c,co,j){const parent=await job(c,co,j);if(!parent)return null;const assessment=await latestAssessment(c,co,j);return {companyId:co,jobId:j,jobStatus:parent.status,assessment,gate:gate(assessment)};}
export async function assessmentHistory(c,co,j,offset=0){if(!await job(c,co,j))return null;integer(offset,0,100000);const rows=(await c.query('SELECT '+cols+' FROM public.job_intake_assessments WHERE company_id=$1 AND job_id=$2 ORDER BY version DESC LIMIT 31 OFFSET $3',[co,j,offset])).rows;if(rows.length>31)throw Error('Intake page limit');const result=[];for(const r of rows.slice(0,30))result.push(await checkedAssessment(c,co,j,r));return {companyId:co,jobId:j,offset,limit:30,hasMore:rows.length>30,rows:result};}
