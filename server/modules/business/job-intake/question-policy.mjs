import {ids,text,keys,list,pick,integer} from './validation.mjs';
export const types=['text','choice','boolean','integer'];
export function validateQuestion(q){
 keys(q,['id','label','type','required','options','condition']);ids(q.id);
 const type=pick(q.type,types);if(typeof q.required!=='boolean')throw TypeError('Invalid required flag');
 const options=list(q.options,0,20).map(x=>text(x,100));
 if(type==='choice'?(options.length<2||new Set(options).size!==options.length):options.length!==0)throw TypeError('Invalid question options');
 let condition=null;if(q.condition!==null){keys(q.condition,['questionId','equals']);ids(q.condition.questionId);const x=q.condition.equals;if(typeof x!=='boolean'&&typeof x!=='string'&&!Number.isSafeInteger(x))throw TypeError('Invalid condition value');condition={questionId:q.condition.questionId,equals:x};}
 return {id:q.id,label:text(q.label,300),type,required:q.required,options,condition};
}
export function answer(q,value){
 if(value===null)return null;
 if(q.type==='text')return text(value,1000);
 if(q.type==='choice')return pick(value,q.options);
 if(q.type==='boolean'){if(typeof value!=='boolean')throw TypeError('Invalid yes/no answer');return value;}
 return integer(value,0,1000000);
}
