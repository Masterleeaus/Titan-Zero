import {instant,iso} from './validation.mjs';
// Donor day gap detection; union intervals first so overlapping visits do not
// invent gaps or double-count demand. Only interior gaps, not unrecorded labor.
export function coverage(spans,minGapMinutes=15){
 if(!Number.isSafeInteger(minGapMinutes)||minGapMinutes<1||minGapMinutes>1440)throw RangeError('Invalid gap threshold');
 const sorted=spans.map(s=>{const a=instant(s.start),b=instant(s.end);if(b<=a)throw Error('Invalid coverage span');return {a,b};}).sort((a,b)=>a.a-b.a||a.b-b.b);
 const merged=[];let total=0;
 for(const s of sorted){total+=s.b-s.a;const last=merged.at(-1);if(last&&s.a<=last.b)last.b=Math.max(last.b,s.b);else merged.push({...s});}
 let union=0;const gaps=[];
 for(let i=0;i<merged.length;i++){const s=merged[i];union+=s.b-s.a;const prev=merged[i-1];if(prev&&s.a-prev.b>=minGapMinutes*60000)gaps.push({start:iso(prev.b),end:iso(s.a),minutes:(s.a-prev.b)/60000});}
 return {coveredMinutes:union/60000,summedMinutes:total/60000,overlappingMinutes:(total-union)/60000,gaps};
}
