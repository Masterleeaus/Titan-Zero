// Owner settings for one booking calendar (#630): weekly hours, buffer and minimum notice, with a version check.
export const calendarWeekdays = ["monday","tuesday","wednesday","thursday","friday","saturday","sunday"] as const;
export type CalendarDay = typeof calendarWeekdays[number];
export type CalendarBreak = {start:string;end:string};
/** Same limit as the server (#630, #1255): breaks such as lunch inside one day's hours. */
export const MAX_CALENDAR_BREAKS_PER_DAY = 4;
/** A day's hours with its breaks. Any other keys the server stores on a day are carried through unchanged. */
export type CalendarDayHours = {enabled:boolean;start:string;end:string;breaks?:CalendarBreak[];[extra:string]:unknown};
export type CalendarHours = Record<CalendarDay,CalendarDayHours>;
export type CalendarSettings = {id:number;name:string;timezone:string;availability:Partial<CalendarHours>|null;bufferMinutes:number;minNoticeMinutes:number;slotIntervalMinutes:number|null;version:number;updatedAt:string};
export const MAX_BUFFER_MINUTES = 240;
export const MAX_MIN_NOTICE_MINUTES = 43200;
/** Start-time choices offered on the card; the server takes any whole number from 5 to 240, or none. */
export const SLOT_INTERVAL_CHOICES = [15,30,60] as const;
const interval=(v:unknown):v is number|null=>v===null||(typeof v==="number"&&Number.isInteger(v)&&v>=5&&v<=240);
const time=/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const whole=(v:unknown,max:number):v is number=>typeof v==="number"&&Number.isInteger(v)&&v>=0&&v<=max;
function fail():never {throw new Error("Calendar settings could not be verified. Reload before changing them.");}

export function calendarSettingsPath(calendarNumber:number){
  if(!Number.isSafeInteger(calendarNumber)||calendarNumber<1)return fail();
  return "/api/desk/business/booking-calendars/"+calendarNumber+"/settings";
}
export function calendarHours(value:unknown):CalendarHours{
  if(value!==null&&(!object(value)||Object.keys(value).some(d=>!(calendarWeekdays as readonly string[]).includes(d))))return fail();
  const source=(value??{}) as Record<string,unknown>;
  return Object.fromEntries(calendarWeekdays.map(day=>{
    const v=source[day];
    if(v===undefined)return [day,{enabled:false,start:"09:00",end:"17:00"}];
    if(!object(v)||typeof v.enabled!=="boolean"||typeof v.start!=="string"||typeof v.end!=="string"||!time.test(v.start)||!time.test(v.end)||v.start>=v.end)return fail();
    const {breaks:rawBreaks,...rest}=v;
    const breaks=calendarBreaks(rawBreaks);
    return [day,breaks.length>0?{...rest,enabled:v.enabled,start:v.start,end:v.end,breaks}:{...rest,enabled:v.enabled,start:v.start,end:v.end}];
  })) as CalendarHours;
}
/** Breaks kept as the server stores them, so a save never drops one; an empty list is sent as no breaks. */
function calendarBreaks(value:unknown):CalendarBreak[]{
  if(value===undefined||value===null)return [];
  if(!Array.isArray(value)||value.length>MAX_CALENDAR_BREAKS_PER_DAY)return fail();
  return value.map(b=>{
    if(!object(b)||Object.keys(b).some(k=>k!=="start"&&k!=="end")||typeof b.start!=="string"||typeof b.end!=="string"||!time.test(b.start)||!time.test(b.end)||b.start>=b.end)return fail();
    return {start:b.start,end:b.end};
  });
}
export function checkedCalendarSettings(v:unknown,calendarNumber:number):CalendarSettings{
  if(!object(v)||v.id!==calendarNumber||typeof v.name!=="string"||!v.name||typeof v.timezone!=="string"||!whole(v.bufferMinutes,MAX_BUFFER_MINUTES)||!whole(v.minNoticeMinutes,MAX_MIN_NOTICE_MINUTES)||!interval(v.slotIntervalMinutes)||typeof v.version!=="number"||!Number.isInteger(v.version)||v.version<1||typeof v.updatedAt!=="string"||!Number.isFinite(Date.parse(v.updatedAt)))return fail();
  calendarHours(v.availability??null);
  return v as CalendarSettings;
}
/** The whole settings set, as the server replaces it, with the version the owner last read. */
export function calendarSettingsPayload(original:CalendarSettings,hours:CalendarHours,bufferMinutes:number,minNoticeMinutes:number,slotIntervalMinutes:number|null=original.slotIntervalMinutes){
  if(!whole(bufferMinutes,MAX_BUFFER_MINUTES)||!whole(minNoticeMinutes,MAX_MIN_NOTICE_MINUTES)||!interval(slotIntervalMinutes))return fail();
  return {name:original.name,timezone:original.timezone,availability:calendarHours(hours),buffer_minutes:bufferMinutes,min_notice_minutes:minNoticeMinutes,slot_interval_minutes:slotIntervalMinutes,expected_version:original.version};
}
/** Notice entered as a number and a unit, stored in minutes. */
export function noticeMinutes(amount:string,unit:"minutes"|"hours"|"days"):number{
  if(!/^\d{1,5}$/.test(amount))return fail();
  const n=Number(amount)*(unit==="days"?1440:unit==="hours"?60:1);
  return whole(n,MAX_MIN_NOTICE_MINUTES)?n:fail();
}
export function noticeParts(minutes:number):{amount:string;unit:"minutes"|"hours"|"days"}{
  if(minutes>0&&minutes%1440===0)return {amount:String(minutes/1440),unit:"days"};
  if(minutes>0&&minutes%60===0)return {amount:String(minutes/60),unit:"hours"};
  return {amount:String(minutes),unit:"minutes"};
}
