// Browser-local date controls explicitly convert to offset-aware UTC instants.
export function localDateTime(value:Date){
 const pad=(v:number)=>String(v).padStart(2,'0');
 return value.getFullYear()+'-'+pad(value.getMonth()+1)+'-'+pad(value.getDate())+'T'+pad(value.getHours())+':'+pad(value.getMinutes());
}
export function attendancePeriod(from:string,to:string){
 const a=new Date(from),b=new Date(to);
 if(!Number.isFinite(a.getTime())||!Number.isFinite(b.getTime())||a>=b||b.getTime()-a.getTime()>32*86400000||localDateTime(a)!==from||localDateTime(b)!==to)throw Error('Choose a valid period of up to 32 days');
 return {from:a.toISOString(),to:b.toISOString()};
}
export function initialAttendancePeriod(now=new Date()){
 const start=new Date(now);start.setDate(start.getDate()-7);start.setHours(0,0,0,0);
 return {from:localDateTime(start),to:localDateTime(now)};
}
export function elapsedLabel(seconds:number){
 if(!Number.isSafeInteger(seconds)||seconds<0)throw Error('Invalid elapsed time');
 return Math.floor(seconds/3600)+'h '+Math.floor((seconds%3600)/60)+'m '+seconds%60+'s';
}

