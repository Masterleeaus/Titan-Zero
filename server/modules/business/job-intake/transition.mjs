import {job} from './scope.mjs';
import {latestAssessment} from './assessment-read.mjs';
import {gate} from './decision-policy.mjs';
import {BusinessHttpError} from '../business-http.mjs';
// No second status writer. Same canonical transaction and lock as the existing route.
// Existing jobs without an attached intake retain legacy behavior.
export async function guardedJobTransition(c,co,j,next,transition,enabled){
 if(enabled&&(next==='scheduled'||next==='in_progress')){
  const parent=await job(c,co,j,true);if(!parent)return null;
  if(parent.status!==next){const assessment=await latestAssessment(c,co,j);const review=gate(assessment);if(!review.allowed)throw new BusinessHttpError(409,review.reason);}
 }
 return transition(c,co,j,next);
}
