import {keys,text,integer,choice,array,categories,frequencies} from './validation.mjs';
import {validateTask,assertTierScope} from './task-policy.mjs';
import {validateMaterial} from './material-policy.mjs';
export function validateTemplate(v){
 keys(v,['name','category','assumptions','exclusions','minimumCents','frequencyDiscountBps','tasks','materials','active']);
 if(typeof v.active!=='boolean')throw TypeError('Invalid template activity');
 const tasks=array(v.tasks,3,50).map(validateTask);assertTierScope(tasks);
 const materials=array(v.materials,0,100).map(m=>validateMaterial(m,tasks));
 if(new Set(materials.map(m=>m.id)).size!==materials.length)throw TypeError('Duplicate material');
 keys(v.frequencyDiscountBps,frequencies);
 const discounts=Object.fromEntries(frequencies.map(k=>[k,integer(v.frequencyDiscountBps[k],0,10000)]));
 if(discounts.once!==0)throw TypeError('One-off discount must be zero');
 return {name:text(v.name,200),category:choice(v.category,categories),assumptions:array(v.assumptions,0,20).map(x=>text(x,500)),exclusions:array(v.exclusions,0,20).map(x=>text(x,500)),minimumCents:v.minimumCents===null?null:integer(v.minimumCents,0,100000000),frequencyDiscountBps:discounts,tasks,materials,active:v.active};
}
