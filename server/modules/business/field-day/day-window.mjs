import {dateKey,zone,instant,iso} from './validation.mjs';
// PostgreSQL resolves both local midnights, rather than assuming a 24-hour day.
// Explicit requested view zone, not a new company timezone or payroll rule.
export function dayWindow(date,timezone,start,end){
 dateKey(date);zone(timezone);const a=instant(start),b=instant(end),minutes=(b-a)/60000;
 if(minutes<=0||minutes>48*60)throw RangeError('Calendar day unavailable');
 return {date,timezone,start:iso(a),end:iso(b),minutes};
}
export function intersection(start,end,window){const a=Math.max(instant(start),instant(window.start)),b=Math.min(instant(end),instant(window.end));return b>a?{start:iso(a),end:iso(b),minutes:(b-a)/60000}:null;}
