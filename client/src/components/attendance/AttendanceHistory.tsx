import {Button} from '@/components/ui/button';
import type {Session} from '@/lib/attendance-client';
const when=(s:string|null)=>s?new Date(s).toLocaleString():'—';
export default function AttendanceHistory({sessions,select}:{sessions:Session[];select?:(r:Session)=>void}){
 return <div className="space-y-2"><h2 className="font-medium">Recorded attendance</h2>{sessions.length===0&&<p className="text-sm text-muted-foreground">No recorded sessions in this period.</p>}{sessions.map(r=><div key={r.id} className="rounded border p-3 text-sm"><div className="font-medium">{r.voidedAt?'Voided':r.clockOutAt?'Closed':'Open'} · version {r.version}</div><p>In: {when(r.clockInAt)}</p><p>Out: {when(r.clockOutAt)}</p>{r.voidedAt&&<p>Voided: {when(r.voidedAt)}</p>}{select&&<Button variant="outline" onClick={()=>select(r)}>Review record</Button>}</div>)}</div>;
}

