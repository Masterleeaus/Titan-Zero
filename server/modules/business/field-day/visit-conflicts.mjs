import {instant,iso} from './validation.mjs';
// Bounded sweep across <=200 assigned visits. Half-open adjacency is not conflict.
// Report individual overlapping pairs, capped for review; exact count retained.
export function visitConflicts(visits){
 const active=visits.filter(v=>v.scheduled&&v.status!=='cancelled');
 const pairs=[];let count=0;
 for(let i=0;i<active.length;i++)for(let j=i+1;j<active.length;j++){
  const a=active[i],b=active[j],start=Math.max(instant(a.scheduled.start),instant(b.scheduled.start)),end=Math.min(instant(a.scheduled.end),instant(b.scheduled.end));
  if(end>start){count++;if(pairs.length<50)pairs.push({firstId:a.id,secondId:b.id,start:iso(start),end:iso(end),minutes:(end-start)/60000});}
 }
 return {count,pairs,truncated:count>pairs.length};
}
