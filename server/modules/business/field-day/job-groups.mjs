// Donor group-visits adapted to canonical job identity rather than inferred property name.
export function groupJobs(visits){
 const groups=new Map();
 for(const v of visits){let g=groups.get(v.jobId);if(!g){g={jobId:v.jobId,title:v.title,visitIds:[],completed:0,cancelled:0,plannedMinutes:0};groups.set(v.jobId,g);}
  g.visitIds.push(v.id);if(v.status==='completed')g.completed++;if(v.status==='cancelled')g.cancelled++;else g.plannedMinutes+=v.scheduled?.minutes??0;
 }
 return [...groups.values()].sort((a,b)=>a.title.localeCompare(b.title)||a.jobId.localeCompare(b.jobId));
}
