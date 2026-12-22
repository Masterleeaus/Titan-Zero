export function localDate(date:Date,timezone:string){const p=new Intl.DateTimeFormat("en-CA",{timeZone:timezone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date);const get=(key:string)=>p.find(x=>x.type===key)?.value;return get("year")+"-"+get("month")+"-"+get("day");}
export function shiftDate(date:string,days:number){const d=new Date(date+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}
export function displayTime(at:string,timezone:string){return new Intl.DateTimeFormat(undefined,{timeZone:timezone,hour:"numeric",minute:"2-digit",month:"short",day:"numeric"}).format(new Date(at));}
export function formatMinutes(n:number){const m=Math.round(n);return Math.floor(m/60)+"h "+m%60+"m";}
export function supportedZone(value:string){try{new Intl.DateTimeFormat("en-AU",{timeZone:value}).format(0);return value.length<=80&&/^(?:UTC|[A-Za-z][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_+.-]+)+)$/.test(value);}catch{return false;}}
