import {record} from './validation.mjs';
import {answer} from './question-policy.mjs';
export function evaluateAnswers(config,values){
 record(values);const known=new Set(config.questions.map(q=>q.id));if(Object.keys(values).some(id=>!known.has(id)))throw TypeError('Unknown intake answer');
 const normalized={},visible=[],missing=[];
 for(const q of config.questions){
  const show=!q.condition||Object.hasOwn(normalized,q.condition.questionId)&&normalized[q.condition.questionId]===q.condition.equals;
  if(!show){if(Object.hasOwn(values,q.id)&&values[q.id]!==null)throw TypeError('Hidden answer must be removed');continue;}
  visible.push(q.id);const v=Object.hasOwn(values,q.id)?answer(q,values[q.id]):null;
  normalized[q.id]=v;if(q.required&&v===null)missing.push({id:q.id,label:q.label});
 }
 return {answers:normalized,visible,missing,complete:missing.length===0};
}
