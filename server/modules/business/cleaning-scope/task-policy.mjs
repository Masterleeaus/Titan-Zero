import {keys,text,integer,choice,ids,units,tiers} from './validation.mjs';
// Each task belongs to its lowest included tier. Optional tasks cannot be silently added.
export function validateTask(v){
 keys(v,['id','label','tier','unit','quantity','extraMinutes','extraCents','optional']);
 ids(v.id);if(typeof v.optional!=='boolean')throw TypeError('Invalid task optional flag');
 return {id:v.id,label:text(v.label,200),tier:choice(v.tier,tiers),unit:choice(v.unit,units),quantity:integer(v.quantity,1,1000),extraMinutes:integer(v.extraMinutes,0,480),extraCents:integer(v.extraCents,0,100000000),optional:v.optional};
}
export function taskSet(tasks,tier,extras=[]){
 choice(tier,tiers);const level=tiers.indexOf(tier),selected=new Set(extras);
 if(selected.size!==extras.length||extras.some(id=>!tasks.some(t=>t.id===id&&t.optional&&tiers.indexOf(t.tier)<=level)))throw TypeError('Invalid optional task selection');
 return tasks.filter(t=>tiers.indexOf(t.tier)<=level&&(!t.optional||selected.has(t.id)));
}
export function assertTierScope(tasks){
 const seen=new Set();for(const t of tasks){if(seen.has(t.id))throw TypeError('Duplicate task');seen.add(t.id);}
 for(const tier of tiers)if(!tasks.some(t=>t.tier===tier&&!t.optional))throw TypeError('Each tier needs additional included scope');
}
