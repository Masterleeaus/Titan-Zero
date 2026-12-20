// Native behavioral adaptation of donor packages/domain/src/payroll.ts.
// Strict offset-aware instants; raw elapsed time is not payable time.
const ISO=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
export function instant(value) {
 if(value instanceof Date){if(!Number.isFinite(value.getTime()))throw RangeError("Invalid attendance time");return new Date(value.getTime());}
 if(typeof value!=="string"||!ISO.test(value))throw RangeError("Explicit offset attendance time required");
 const date=new Date(value),year=Number(value.slice(0,4)),month=Number(value.slice(5,7)),day=Number(value.slice(8,10));
 const dateCheck=new Date(Date.UTC(year,month-1,day));
 if(!Number.isFinite(date.getTime())||year<1900||dateCheck.getUTCFullYear()!==year||dateCheck.getUTCMonth()!==month-1||dateCheck.getUTCDate()!==day||
 Number(value.slice(11,13))>23||Number(value.slice(14,16))>59||Number(value.slice(17,19))>59)throw RangeError("Invalid attendance time");
 return date;
}
export function interval(start,end,now) {
 const a=instant(start),b=instant(end),n=instant(now);
 if(a>=b||b>n)throw RangeError("Invalid attendance interval");
 return {start:a,end:b};
}
export function windowRange(from,to) {
 const a=instant(from),b=instant(to);
 if(a>=b||b-a>32*86400000)throw RangeError("Attendance range must be 1–32 days or less");
 return {from:a,to:b};
}
export function overlap(aStart,aEnd,bStart,bEnd) {
 return instant(aStart)<instant(bEnd)&&instant(bStart)<instant(aEnd);
}
export function elapsedSeconds(start,end,range) {
 const a=instant(start).getTime(),b=instant(end).getTime();
 if(b<=a)throw RangeError("Invalid elapsed interval");
 const lo=Math.max(a,instant(range.from).getTime()),hi=Math.min(b,instant(range.to).getTime());
 return Math.max(0,Math.floor((hi-lo)/1000));
}

