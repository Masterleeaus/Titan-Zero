import {useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {readStaffDirectory,type Scope} from '@/lib/attendance-client';
export default function AttendanceStaffPicker({scope,busy,onSelect}:{scope:Scope;busy:boolean;onSelect:(id:string|null)=>void}){
 const [search,setSearch]=useState(''),[rows,setRows]=useState<Awaited<ReturnType<typeof readStaffDirectory>>>([]),[error,setError]=useState(''),[id,setId]=useState(''),[loading,setLoading]=useState(false);
 useEffect(()=>{let active=true;setLoading(true);setRows([]);setId('');setError('');
  readStaffDirectory(scope,search).then(r=>{if(active)setRows(r);}).catch(()=>{if(active)setError('Staff directory unavailable.');}).finally(()=>{if(active)setLoading(false);});
  return()=>{active=false;};
 },[scope.companyId,scope.actorId,search]);
 return <div className="space-y-2"><label>Find active staff<Input value={search} maxLength={100} onChange={e=>setSearch(e.target.value)} disabled={busy}/></label>
 <select className="h-10 w-full rounded border bg-background" aria-label="Staff account" value={id} disabled={busy||loading} onChange={e=>setId(e.target.value)}><option value="">Select staff</option>{rows.map(r=><option value={r.id} key={r.id}>{r.name} ({r.role})</option>)}</select>
 {error&&<p role="alert">{error}</p>}{rows.length===100&&<p className="text-xs">Refine the search to see other staff.</p>}
 <div className="flex gap-2"><Button disabled={busy||loading||!rows.some(r=>r.id===id)} onClick={()=>onSelect(id)}>Review staff</Button><Button variant="outline" disabled={busy} onClick={()=>onSelect(null)}>My history</Button></div></div>;
}
