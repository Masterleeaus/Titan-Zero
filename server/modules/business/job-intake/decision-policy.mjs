import {pick,text,decisions} from './validation.mjs';
import {BusinessHttpError} from '../business-http.mjs';
export function decisionReview(result,decision,reason){
 pick(decision,decisions);const explanation=text(reason,2000);
 if(decision==='approved'&&!result.complete)throw new BusinessHttpError(409,'Required intake answers are missing');
 return {decision,reason:explanation,ready:decision==='approved'&&result.complete};
}
export function gate(assessment){
 if(!assessment)return {configured:false,allowed:true,reason:null};
 if(!assessment.complete)return {configured:true,allowed:false,reason:'Required intake answers missing'};
 if(assessment.decision!=='approved')return {configured:true,allowed:false,reason:'Explicit intake approval required'};
 return {configured:true,allowed:true,reason:null};
}
