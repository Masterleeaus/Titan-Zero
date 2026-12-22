import {keys,text,integer,choice,ids,inclusion} from './validation.mjs';
// Material requirements are planning evidence, not inventory reservation or supplier order.
export function validateMaterial(v,tasks){
 keys(v,['id','taskId','name','unit','quantityMilli','inclusion']);ids(v.id,v.taskId);
 if(!tasks.some(t=>t.id===v.taskId))throw TypeError('Material task missing');
 return {id:v.id,taskId:v.taskId,name:text(v.name,200),unit:text(v.unit,50),quantityMilli:integer(v.quantityMilli,1,1000000000),inclusion:choice(v.inclusion,inclusion)};
}
export function materialPlan(materials,tasks){
 const selected=new Map(tasks.map(t=>[t.id,t]));
 return materials.filter(m=>selected.has(m.taskId)).map(m=>{
  const t=selected.get(m.taskId),quantityMilli=m.quantityMilli*t.quantity;
  if(!Number.isSafeInteger(quantityMilli)||quantityMilli>1000000000)throw RangeError('Material quantity too large');
  return {...m,quantityMilli,reservationAuthorized:false,purchaseAuthorized:false};
 });
}
