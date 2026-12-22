import {keys,text,list,pick,categories} from './validation.mjs';
import {validateQuestion,answer} from './question-policy.mjs';
export function templateConfig(v){
 keys(v,['name','category','description','questions','active']);if(typeof v.active!=='boolean')throw TypeError('Invalid active state');
 const questions=list(v.questions,1,50).map(validateQuestion),seen=new Map();
 for(const q of questions){if(seen.has(q.id))throw TypeError('Duplicate question');if(q.condition){const parent=seen.get(q.condition.questionId);if(!parent||parent.type==='text'||answer(parent,q.condition.equals)!==q.condition.equals)throw TypeError('Invalid forward or incompatible condition');}seen.set(q.id,q);}
 return {name:text(v.name,200),category:pick(v.category,categories),description:text(v.description,2000),questions,active:v.active};
}
