import {Button} from '@/components/ui/button';
import type {Session} from '@/lib/attendance-client';
export default function AttendanceClock({current,busy,action}:{current:Session|null;busy:boolean;action:()=>void}){
 return <div className="rounded border p-4"><h2 className="font-medium">{current?'Clocked in':'Not clocked in'}</h2>{current&&<p className="text-sm">Started {new Date(current.clockInAt).toLocaleString()}</p>}<Button className="mt-3" disabled={busy} onClick={action}>{current?'Clock out':'Clock in'}</Button><p className="mt-2 text-xs text-muted-foreground">Server-recorded attendance, not a payroll or job completion record.</p></div>;
}

