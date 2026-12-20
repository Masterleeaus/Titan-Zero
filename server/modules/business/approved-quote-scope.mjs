// Native adaptation of Field Service Workforce apps/web/lib/estimates/job-from-estimate.ts
// at e74cfa4523de1fc33fa7c7b867cc90accecc2923. Use historical approved service facts,
// not mutable catalogue data, commercial totals, private notes or customer addresses.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const whole=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const label=v=>typeof v==='string'&&v.trim().length>0&&v.length<=200&&!Array.from(v).some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127);
const invalid=()=>{throw Error('Approved quote scope requires reconciliation');};
export function approvedQuoteScope(q){
 if(!q||q.status!=='approved')return invalid();
 const snapshot=q.multiline_snapshot;
 if(snapshot!=null){
  if(snapshot.version!==1||!Array.isArray(snapshot.lines)||snapshot.lines.length<1||snapshot.lines.length>200)return invalid();
  const seen=new Set();
  const lines=snapshot.lines.map(l=>{
   if(!l||typeof l.id!=='string'||!UUID.test(l.id)||seen.has(l.id.toLowerCase())||
      !label(l.serviceName)||!whole(l.serviceVersion,1,2147483647)||
      !whole(l.quantity,1,1000000)||!whole(l.durationMinutes,5,480))return invalid();
   seen.add(l.id.toLowerCase());
   return `${l.quantity} × ${l.serviceName.trim()} — ${l.durationMinutes} min per unit`;
  });
  return 'Approved service scope (quoted durations):\n'+lines.join('\n');
 }
 // A legacy quote without a catalogue snapshot is not evidence of any particular task.
 if(q.service_id==null&&q.service_name==null&&q.service_version==null&&q.duration_minutes==null)return null;
 if(typeof q.service_id!=='string'||!UUID.test(q.service_id)||!label(q.service_name)||
    !whole(q.service_version,1,2147483647)||!whole(q.duration_minutes,5,480))return invalid();
 return `Approved service scope (quoted durations):\n1 × ${q.service_name.trim()} — ${q.duration_minutes} min per unit`;
}
