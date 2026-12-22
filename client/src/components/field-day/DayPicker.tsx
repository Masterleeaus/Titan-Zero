import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {localDate,shiftDate,supportedZone} from "@/lib/field-day-date";
export function DayPicker({date,zone,setDate,setZone,busy}:{date:string;zone:string;setDate:(v:string)=>void;setZone:(v:string)=>void;busy:boolean}){
 const valid=supportedZone(zone);
 return <section className="grid gap-2"><div className="grid gap-2 sm:grid-cols-2"><Label className="grid gap-1">Calendar day<Input type="date" min="2000-01-01" max="2100-12-31" value={date} onChange={e=>setDate(e.target.value)}/></Label><Label className="grid gap-1">View timezone (IANA)<Input value={zone} maxLength={80} onChange={e=>setZone(e.target.value)} placeholder="Australia/Melbourne"/></Label></div><div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy||!date||date<="2000-01-01"} onClick={()=>setDate(shiftDate(date,-1))}>Previous day</Button><Button variant="outline" disabled={busy||!valid} onClick={()=>setDate(localDate(new Date(),zone))}>Today</Button><Button variant="outline" disabled={busy||!date||date>="2100-12-31"} onClick={()=>setDate(shiftDate(date,1))}>Next day</Button></div><p className="text-xs">View timezone only. It does not set company payroll or attendance policy.</p>{!valid&&<p role="alert">Enter a valid timezone such as Australia/Melbourne or UTC.</p>}</section>;
}
