import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
export default function AttendancePeriod({from,to,setFrom,setTo,refresh,busy}:{from:string;to:string;setFrom:(s:string)=>void;setTo:(s:string)=>void;refresh:()=>void;busy:boolean}){
 return <form className="grid gap-2 sm:grid-cols-3" onSubmit={e=>{e.preventDefault();refresh();}}><label>From (local)<Input type="datetime-local" value={from} onChange={e=>setFrom(e.target.value)} required/></label><label>To (local)<Input type="datetime-local" value={to} onChange={e=>setTo(e.target.value)} required/></label><Button type="submit" disabled={busy}>Load period</Button></form>;
}

