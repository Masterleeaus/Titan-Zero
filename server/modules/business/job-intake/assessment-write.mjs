import {ids,integer,text} from './validation.mjs';
import {job,audit,conflict} from './scope.mjs';
import {readTemplate,latestTemplate} from './template-store.mjs';
import {cols,checkedAssessment,latestAssessment} from './assessment-read.mjs';
import {evaluateAnswers} from './answer-policy.mjs';
import {decisionReview} from './decision-policy.mjs';
export async function recordAssessment(c,co,j,actor,input){
 ids(co,j,input.id,input.templateRevisionId);text(actor,255);const version=integer(input.expectedVersion,0,2147483646)+1;
 const parent=await job(c,co,j,true);if(!parent)return null;
 const template=await readTemplate(c,co,input.templateRevisionId);if(!template)return null;
 const evaluated=evaluateAnswers(template.config,input.answers),review=decisionReview(evaluated,input.decision,input.reason);
 const replay=await checkedAssessment(c,co,j,(await c.query('SELECT '+cols+' FROM public.job_intake_assessments WHERE company_id=$1 AND job_id=$2 AND id=$3',[co,j,input.id])).rows[0]);
 if(replay){if(replay.version!==version||replay.templateRevisionId!==template.id||replay.actorId!==actor||replay.decision!==review.decision||replay.reason!==review.reason||JSON.stringify(replay.answers)!==JSON.stringify(evaluated.answers))conflict();return replay;}
 if(!['draft','scheduled'].includes(parent.status))conflict();
 const last=await latestAssessment(c,co,j);if((last?.version??0)!==version-1)conflict();
 // Existing job snapshots may continue with their pinned revision; a newly selected template must be latest and active.
 if(last?.templateRevisionId!==template.id){const latest=await latestTemplate(c,co,template.templateId);if(!template.config.active||latest?.id!==template.id)conflict();}
 const row=await checkedAssessment(c,co,j,(await c.query('INSERT INTO public.job_intake_assessments(id,company_id,job_id,version,template_revision_id,actor_id,answers,decision,reason) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) ON CONFLICT DO NOTHING RETURNING '+cols,[input.id,co,j,version,template.id,actor,JSON.stringify(evaluated.answers),review.decision,review.reason])).rows[0]);
 if(!row)conflict();await audit(c,co,actor,'assessment',row.id);return row;
}
