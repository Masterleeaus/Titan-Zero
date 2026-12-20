import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {exportEvidence,type Scope} from '@/lib/attendance-client';
import {evidenceCsv} from '@/lib/attendance-csv';
import {elapsedLabel} from '@/lib/attendance-period';
export default function AttendanceExport({scope,staff,from,to}:{scope:Scope;staff:string;from:string;to:string}){
 const [busy,setBusy]=useState(false),[confirmed,setConfirmed]=useState(false),[notice,setNotice]=useState('');
 async function download(){if(!confirmed||busy)return;setBusy(true);setNotice('');try{
  const evidence=await exportEvidence(scope,staff,from,to);
  const url=URL.createObjectURL(new Blob([evidenceCsv(evidence)],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download='attendance-evidence.csv';a.click();URL.revokeObjectURL(url);
  setNotice('Exported '+evidence.sessions.length+' recorded sessions · '+elapsedLabel(evidence.totalElapsedSeconds)+' raw elapsed time.');setConfirmed(false);
 }catch{setNotice('Export unavailable. Resolve open or inconsistent sessions and reload.');}finally{setBusy(false);}}
 return <div className="rounded border p-3 space-y-2"><p className="text-sm">Raw attendance evidence only; no awards, breaks, wages, overtime or payroll submission.</p><label className="flex gap-2"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>Confirm evidence export</label><Button variant="outline" disabled={!confirmed||busy} onClick={()=>void download()}>Export CSV</Button>{notice&&<p role="status">{notice}</p>}</div>;
}

