import { useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization } from "@/lib/workspace-company-request";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { calendarWeekdays, calendarHours, checkedCalendarSettings, calendarSettingsPayload, calendarSettingsPath, noticeMinutes, noticeParts, MAX_BUFFER_MINUTES, SLOT_INTERVAL_CHOICES, MAX_CALENDAR_BREAKS_PER_DAY, type CalendarBreak, type CalendarHours, type CalendarSettings } from "@/lib/calendar-booking-settings";

type Unit="minutes"|"hours"|"days";
type Draft={hours:CalendarHours;buffer:string;notice:string;unit:Unit;interval:string;original:CalendarSettings};

/** Owner and admin settings for one booking calendar (#630): weekly hours, buffer between bookings and minimum notice. */
export function CalendarBookingSettings({companyId,actorId,calendarNumber,disabled,onChanged}:{companyId:string;actorId:string;calendarNumber:number;disabled:boolean;onChanged:()=>void}){
  const client=useQueryClient();
  const [draft,setDraft]=useState<Draft|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const running=useRef(false);
  const key=["calendar-booking-settings",companyId,actorId,calendarNumber];
  async function request(method:string,path:string,body?:unknown){
    const response=await apiRequest(method,path,body,{expectedCompanyId:companyId,expectedActorId:actorId});
    const result=await response.json();
    checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);
    if(!result||!Object.hasOwn(result,"data"))throw new Error("Calendar settings response unavailable.");
    return result.data as unknown;
  }
  const settings=useQuery({queryKey:key,queryFn:async()=>checkedCalendarSettings(await request("GET",calendarSettingsPath(calendarNumber)),calendarNumber),retry:false,staleTime:0,refetchOnWindowFocus:true});
  const blocked=disabled||busy;
  const unchanged=settings.isSuccess&&!settings.isFetching&&draft!==null&&JSON.stringify(settings.data)===JSON.stringify(draft.original);
  function edit(){
    const row=settings.data;if(!row)return;
    const parts=noticeParts(row.minNoticeMinutes);
    setDraft({hours:calendarHours(row.availability),buffer:String(row.bufferMinutes),notice:parts.amount,unit:parts.unit,interval:row.slotIntervalMinutes===null?"":String(row.slotIntervalMinutes),original:row});setError("");setNotice("");
  }
  async function save(e:FormEvent){
    e.preventDefault();
    if(blocked||running.current||!draft||!unchanged)return;
    running.current=true;setBusy(true);setError("");setNotice("");onChanged();
    try{
      const buffer=/^\d{1,3}$/.test(draft.buffer)?Number(draft.buffer):-1;
      const body=calendarSettingsPayload(draft.original,draft.hours,buffer,noticeMinutes(draft.notice,draft.unit),draft.interval===""?null:Number(draft.interval));
      checkedCalendarSettings(await request("PUT",calendarSettingsPath(calendarNumber),body),calendarNumber);
      setDraft(null);setNotice("Calendar settings saved. Existing bookings were not moved.");
    }catch(err){setError(err instanceof Error?err.message:"Request failed. Reload the calendar settings before trying again.");}
    finally{running.current=false;setBusy(false);await client.invalidateQueries({queryKey:key});onChanged();}
  }
  const setDay=(day:typeof calendarWeekdays[number],patch:Partial<CalendarHours[typeof day]>)=>setDraft(d=>d&&{...d,hours:{...d.hours,[day]:{...d.hours[day],...patch}}});
  const setBreaks=(day:typeof calendarWeekdays[number],breaks:CalendarBreak[])=>setDay(day,{breaks});
  return <Card className="space-y-3 p-4">
    <h3 className="font-semibold">Calendar booking settings</h3>
    <p className="text-sm text-muted-foreground">Working hours with breaks such as lunch, the gap between bookings and how much notice customers must give. Changes never move or cancel existing bookings.</p>
    {settings.isError&&<p role="alert">Calendar settings are unavailable. Only an owner or admin can change them.</p>}
    {settings.isSuccess&&!draft&&<div className="space-y-2">
      <p>{settings.data.name} · {settings.data.timezone} · {settings.data.bufferMinutes} minutes between bookings · {settings.data.minNoticeMinutes===0?"no minimum notice":"at least "+noticeParts(settings.data.minNoticeMinutes).amount+" "+noticeParts(settings.data.minNoticeMinutes).unit+" notice"} · {settings.data.slotIntervalMinutes===null?"start times one booking apart":"start times every "+settings.data.slotIntervalMinutes+" minutes"}</p>
      <Button variant="outline" disabled={blocked||settings.isFetching} onClick={edit}>Edit calendar settings</Button>
    </div>}
    {draft&&<form className="space-y-3" onSubmit={save}>
      {calendarWeekdays.map(day=><div key={day} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Label className="flex items-center gap-2 capitalize"><input type="checkbox" checked={draft.hours[day].enabled} disabled={blocked} onChange={e=>setDay(day,{enabled:e.target.checked})}/>{day}</Label>
        <Input aria-label={"Calendar "+day+" start"} type="time" value={draft.hours[day].start} disabled={blocked||!draft.hours[day].enabled} onChange={e=>setDay(day,{start:e.target.value})}/>
        <Input aria-label={"Calendar "+day+" end"} type="time" value={draft.hours[day].end} disabled={blocked||!draft.hours[day].enabled} onChange={e=>setDay(day,{end:e.target.value})}/>
        {(draft.hours[day].breaks??[]).map((b,i)=><div key={i} className="flex flex-wrap items-center gap-2 sm:col-span-3 sm:pl-6">
          <span className="text-sm">Break</span>
          <Input aria-label={"Calendar "+day+" break "+(i+1)+" start"} type="time" className="w-32" value={b.start} disabled={blocked||!draft.hours[day].enabled} onChange={e=>setBreaks(day,(draft.hours[day].breaks??[]).map((x,j)=>j===i?{...x,start:e.target.value}:x))}/>
          <Input aria-label={"Calendar "+day+" break "+(i+1)+" end"} type="time" className="w-32" value={b.end} disabled={blocked||!draft.hours[day].enabled} onChange={e=>setBreaks(day,(draft.hours[day].breaks??[]).map((x,j)=>j===i?{...x,end:e.target.value}:x))}/>
          <Button type="button" variant="outline" disabled={blocked} onClick={()=>setBreaks(day,(draft.hours[day].breaks??[]).filter((_,j)=>j!==i))}>Remove break</Button>
        </div>)}
        {draft.hours[day].enabled&&(draft.hours[day].breaks??[]).length<MAX_CALENDAR_BREAKS_PER_DAY&&<div className="sm:col-span-3 sm:pl-6"><Button type="button" variant="outline" disabled={blocked} onClick={()=>setBreaks(day,[...(draft.hours[day].breaks??[]),{start:"12:00",end:"12:30"}])}>Add break</Button></div>}
      </div>)}
      <Label className="grid gap-2">Minutes between bookings (0 to {MAX_BUFFER_MINUTES})<Input inputMode="numeric" value={draft.buffer} disabled={blocked} onChange={e=>setDraft({...draft,buffer:e.target.value})}/></Label>
      <div className="grid gap-2 sm:grid-cols-2">
        <Label className="grid gap-2">Minimum notice<Input inputMode="numeric" value={draft.notice} disabled={blocked} onChange={e=>setDraft({...draft,notice:e.target.value})}/></Label>
        <Label className="grid gap-2">Unit<select className="h-10 rounded border px-2" value={draft.unit} disabled={blocked} onChange={e=>setDraft({...draft,unit:e.target.value as Unit})}><option value="minutes">minutes</option><option value="hours">hours</option><option value="days">days</option></select></Label>
      </div>
      <Label className="grid gap-2">Offer start times<select className="h-10 rounded border px-2" value={draft.interval} disabled={blocked} onChange={e=>setDraft({...draft,interval:e.target.value})}><option value="">One booking length apart</option>{[...new Set([...SLOT_INTERVAL_CHOICES,...(draft.original.slotIntervalMinutes===null?[]:[draft.original.slotIntervalMinutes])])].map(m=><option key={m} value={String(m)}>Every {m} minutes</option>)}</select></Label>
      {!unchanged&&<p role="status">Settings are refreshing or changed. Reload before saving.</p>}
      <div className="flex gap-2"><Button type="submit" disabled={blocked||!unchanged}>Save calendar settings</Button><Button type="button" variant="outline" disabled={blocked} onClick={()=>setDraft(null)}>Cancel</Button></div>
    </form>}
    {error&&<p role="alert" className="text-destructive">{error}</p>}
    {notice&&<p role="status">{notice}</p>}
  </Card>;
}
