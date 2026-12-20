import type {Evidence} from './attendance-client';
function cell(v:string|number){
 const s=String(v);
 // Spreadsheet formula injection protection; quote every cell.
 const safe=/^[\s]*[=+\-@]/.test(s)?"'"+s:s;
 return '"'+safe.replaceAll('"','""')+'"';
}
export function evidenceCsv(d:Evidence){
 if(d.kind!=='raw_attendance_evidence'||d.payrollCalculated!==false)throw Error('Invalid attendance evidence');
 const header=['staff_id','session_id','clock_in_utc','clock_out_utc','elapsed_seconds_in_period','record_version','period_from_utc','period_to_utc','observed_at_utc'];
 return [header.map(cell).join(','),...d.sessions.map(r=>[d.staffId,r.id,r.clockInAt,r.clockOutAt??'',r.elapsedSeconds,r.version,d.from,d.to,d.observedAt].map(cell).join(','))].join('\r\n')+'\r\n';
}

