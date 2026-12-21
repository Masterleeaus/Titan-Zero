export const weekdays = ["monday","tuesday","wednesday","thursday","friday","saturday","sunday"] as const;
export type Day = typeof weekdays[number];
export type Break = {start:string;end:string};
export type DayHours = {enabled:boolean;start:string;end:string;breaks?:Break[]};
export type Hours = Record<Day,DayHours>;
/** Same limit as the server (#630): breaks such as lunch inside one day's hours. */
export const MAX_BREAKS_PER_DAY = 4;
export type HoursRow = {companyId:string;staffUserId:string;timezone:string;availability:Partial<Hours>;version:number;generation:string;createdAt:string;updatedAt:string};
export type LeaveRow = {id:string;companyId:string;staffUserId:string;startsAt:string;endsAt:string;reason:string|null};
export type Conflict = {id:string;startsAt:string;endsAt:string;status:"confirmed"};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const staffId=/^[A-Za-z0-9._:@-]{1,128}$/;
const time=/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const instant=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(v)&&Number.isFinite(Date.parse(v));
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
function fail():never {throw new Error("Staff settings could not be verified. Reload before changing them.");}
export function settingsPath(staff:string,kind:"hours"|"time-off",id?:string){
  if(!staffId.test(staff)||(id!==undefined&&(kind!=="time-off"||!uuid.test(id))))return fail();
  return "/api/desk/business/staff/"+encodeURIComponent(staff)+"/"+kind+(id?"/"+id:"");
}
export function normalizedHours(value:unknown):Hours{
  if(!object(value)||Object.keys(value).some(d=>!(weekdays as readonly string[]).includes(d)))return fail();
  return Object.fromEntries(weekdays.map(day=>{
    const v=value[day];
    if(v===undefined)return [day,{enabled:false,start:"09:00",end:"17:00"}];
    if(!object(v)||typeof v.enabled!=="boolean"||typeof v.start!=="string"||typeof v.end!=="string"||!time.test(v.start)||!time.test(v.end)||v.start>=v.end)return fail();
    const breaks=normalizedBreaks(v.breaks);
    return [day,breaks.length>0?{enabled:v.enabled,start:v.start,end:v.end,breaks}:{enabled:v.enabled,start:v.start,end:v.end}];
  })) as Hours;
}
/** Breaks kept exactly as the server stores them, so saving hours never drops a break (#630). */
function normalizedBreaks(value:unknown):Break[]{
  if(value===undefined||value===null)return [];
  if(!Array.isArray(value)||value.length>MAX_BREAKS_PER_DAY)return fail();
  return value.map(b=>{
    if(!object(b)||Object.keys(b).some(k=>k!=="start"&&k!=="end")||typeof b.start!=="string"||typeof b.end!=="string"||!time.test(b.start)||!time.test(b.end)||b.start>=b.end)return fail();
    return {start:b.start,end:b.end};
  });
}
export function hoursPayload(timezone:string,availability:unknown,expectedVersion:number|null,expectedGeneration:string|null){
  if(typeof timezone!=="string"||!timezone||timezone.length>64||(expectedVersion!==null&&(!Number.isInteger(expectedVersion)||expectedVersion<1||expectedVersion>2147483646)))return fail();
  if(expectedVersion===null?expectedGeneration!==null:typeof expectedGeneration!=="string"||!uuid.test(expectedGeneration)||expectedGeneration!==expectedGeneration.toLowerCase())return fail();
  try{new Intl.DateTimeFormat("en",{timeZone:timezone});}catch{return fail();}
  return {timezone,availability:normalizedHours(availability),expectedVersion,expectedGeneration};
}
export function checkedHours(v:unknown,company:string,staff:string):HoursRow|null{
  if(v===null)return null;
  if(!object(v)||v.companyId!==company||v.staffUserId!==staff||typeof v.timezone!=="string"||typeof v.version!=="number"||typeof v.generation!=="string"||!instant(v.createdAt)||!instant(v.updatedAt))return fail();
  hoursPayload(v.timezone,v.availability,v.version,v.generation);
  return v as HoursRow;
}
export function checkedLeave(v:unknown,company:string,staff:string):LeaveRow{
  if(!object(v)||v.companyId!==company||v.staffUserId!==staff||typeof v.id!=="string"||!uuid.test(v.id)||!instant(v.startsAt)||!instant(v.endsAt)||Date.parse(v.endsAt)<=Date.parse(v.startsAt)||(v.reason!==null&&typeof v.reason!=="string"))return fail();
  return v as LeaveRow;
}
export function checkedLeaveList(v:unknown,company:string,staff:string):LeaveRow[]{
  if(!Array.isArray(v))return fail();
  const rows=v.map(row=>checkedLeave(row,company,staff));
  if(new Set(rows.map(r=>r.id)).size!==rows.length)return fail();
  return rows;
}
export function leavePayload(start:string,end:string,reason:string){
  const parse=(s:string)=>{if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(s))return fail();const d=new Date(s+":00Z");if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,16)!==s)return fail();return d;};
  const a=parse(start),b=parse(end);
  if(b<=a||b.getTime()-a.getTime()>366*86400000||reason.trim().length>500)return fail();
  return {starts_at:a.toISOString(),ends_at:b.toISOString(),reason:reason.trim()||null};
}
export function checkedLeaveResult(v:unknown,company:string,staff:string):{timeOff:LeaveRow;created:boolean;overlappingBookings:Conflict[]}{
  if(!object(v)||typeof v.created!=="boolean"||!Array.isArray(v.overlappingBookings))return fail();
  const timeOff=checkedLeave(v.timeOff,company,staff);
  const overlappingBookings=v.overlappingBookings.map((row:unknown)=>{
    if(!object(row)||typeof row.id!=="string"||!uuid.test(row.id)||row.status!=="confirmed"||!instant(row.startsAt)||!instant(row.endsAt)||Date.parse(row.endsAt)<=Date.parse(row.startsAt)||Date.parse(row.startsAt)>=Date.parse(timeOff.endsAt)||Date.parse(row.endsAt)<=Date.parse(timeOff.startsAt))return fail();
    return {id:row.id,startsAt:row.startsAt,endsAt:row.endsAt,status:"confirmed" as const};
  });
  return {timeOff,created:v.created,overlappingBookings};
}
