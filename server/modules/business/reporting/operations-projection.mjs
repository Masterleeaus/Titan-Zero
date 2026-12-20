import {count,sum,isId} from './integrity.mjs';
const jobStates=['draft','scheduled','in_progress','completed','cancelled'];
const quoteStates=['draft','sent','approved','declined','expired'];
const visitStates=['scheduled','arrived','in_progress','completed','cancelled'];
function statusRows(groups,states){
 const seen=new Set(),out=states.map(status=>({status,count:0}));
 for(const g of groups){if(!states.includes(g.status)||seen.has(g.status))throw Error('Invalid operation status group');seen.add(g.status);out.find(x=>x.status===g.status).count=count(g.count);}
 return out;
}
export function operationsProjection(jobs,quotes,visits,staff){
 const jobStatuses=statusRows(jobs,jobStates),quoteStatuses=statusRows(quotes,quoteStates),visitStatuses=statusRows(visits,visitStates);
 const quoteTotal=sum(quoteStatuses.map(x=>x.count)),approved=quoteStatuses.find(x=>x.status==='approved').count;
 const seen=new Set();if(staff.length>101)throw Error('Invalid staff report');
 const rows=staff.slice(0,100).map(g=>{
  if(g.staffId!==null&&!isId(g.staffId)||seen.has(g.staffId))throw Error('Invalid staff report identity');seen.add(g.staffId);
  const total=count(g.count),completed=count(g.completed),invalidIntervals=count(g.invalidIntervals);
  if(completed>total||invalidIntervals>total)throw Error('Invalid staff totals');
  return {staffId:g.staffId,scheduledVisits:total,completedVisits:completed,plannedMinutes:invalidIntervals?null:count(g.plannedSeconds)/60,invalidIntervals};
 });
 return {jobStatuses,quoteStatuses,visitStatuses,quoteTotal,approvedQuoteShare:quoteTotal?approved/quoteTotal:null,staff:rows,staffTruncated:staff.length>100};
}
