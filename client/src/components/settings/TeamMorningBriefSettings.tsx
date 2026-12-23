import {useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Card} from '@/components/ui/card';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {apiRequest} from '@/lib/queryClient';
import {AuthStorage} from '@/lib/auth-storage';
import {checkedWorkspaceAuthorization,workspaceActorId} from '@/lib/workspace-company-request';
const path='/api/workforce/team-morning-brief';
type CompanyList={activeCompanyId:string|null;companies:Array<{id:string;role:string|null}>};
type Setting={enabled:boolean;timezone:string;revision:number;actorId:string};
function checked(value:unknown,companyId:string,actorId:string){
 if(!value||typeof value!=='object')throw Error('Invalid schedule receipt');
 const r=value as {companyId?:unknown;actorId?:unknown;setting?:unknown;available?:unknown};
 if(r.companyId!==companyId||r.actorId!==actorId||typeof r.available!=='boolean')throw Error('Invalid schedule scope');
 if(r.setting===null)return {setting:null,available:r.available};
 if(!r.setting||typeof r.setting!=='object')throw Error('Invalid schedule receipt');
 const s=r.setting as Partial<Setting>;
 if(typeof s.enabled!=='boolean'||typeof s.timezone!=='string'||typeof s.revision!=='number'||!Number.isInteger(s.revision)||s.revision<1||typeof s.actorId!=='string')throw Error('Invalid schedule receipt');
 return {setting:{enabled:s.enabled,timezone:s.timezone,revision:s.revision,actorId:s.actorId},available:r.available};
}
export function TeamMorningBriefSettings(){
 const companies=useQuery({queryKey:['/api/auth/companies'],queryFn:async()=>(await apiRequest('GET','/api/auth/companies')).json() as Promise<CompanyList>,retry:false,staleTime:0,refetchOnMount:'always'});
 if(!companies.isSuccess||companies.isFetching)return null;
 const active=companies.data.companies.find(c=>c.id===companies.data.activeCompanyId);
 if(active?.role!=='owner')return null;
 try{return <Editor key={active.id+':'+workspaceActorId(AuthStorage.getAuthHeader(),active.id)} companyId={active.id} actorId={workspaceActorId(AuthStorage.getAuthHeader(),active.id)}/>;}catch{return null;}
}
function Editor({companyId,actorId}:{companyId:string;actorId:string}){
 const key=['team-morning-brief',companyId,actorId],scope={expectedCompanyId:companyId,expectedActorId:actorId};
 const verify=()=>checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);
 const cache=useQueryClient();const [timezone,setTimezone]=useState('');const [busy,setBusy]=useState(false);const [notice,setNotice]=useState('');const [uncertain,setUncertain]=useState(false);
 const q=useQuery({queryKey:key,queryFn:async()=>{verify();const r=await apiRequest('GET',path,undefined,scope);const value=checked(await r.json(),companyId,actorId);verify();return value;},retry:false,staleTime:0,refetchOnWindowFocus:true});
 const locked=busy||q.isFetching||!q.data||uncertain;
 const zone=timezone||q.data?.setting?.timezone||'';
 async function save(enabled:boolean){if(locked||!q.data||!zone)return;setBusy(true);setNotice('');try{
  verify();const expectedRevision=q.data.setting?.revision??null;
  const res=await apiRequest('PUT',path,{enabled,timezone:zone,expectedRevision},scope);const result=checked(await res.json(),companyId,actorId);verify();
  if(result.setting?.enabled!==enabled||result.setting.timezone!==zone||result.setting.actorId!==actorId||result.setting.revision!==(expectedRevision??0)+1)throw Error('Schedule receipt mismatch');
  cache.setQueryData(key,result);setNotice(enabled?'Morning brief enabled. One local-day attempt during 09:00–10:59.':'Morning brief paused.');
 }catch{setUncertain(true);setNotice('Change unconfirmed. Reload and review before trying again.');}finally{setBusy(false);}}
 return <Card className="p-4 space-y-3"><h3 className="text-lg font-semibold">Agent Team morning brief</h3><p>Owner-only opt-in. Requires an active connected BYOK Team plan, monthly budget, active Operations lead and specialist. One attempt between 09:00 and 10:59 local time; no model calls, customer messages or automatic writes to operational records.</p>
 {q.data&&!q.data.available&&<p>Server scheduling is unavailable; existing activation may be paused.</p>}
 {q.isError&&<p>Could not read schedule settings.</p>}
 <p>Activation: {q.data?.setting?.enabled?'Enabled':'Paused'}</p><label>Time zone <Input value={zone} onChange={e=>setTimezone(e.target.value)} placeholder="Australia/Melbourne" disabled={locked}/></label>
 <div className="flex gap-2"><Button disabled={locked||!zone||!q.data?.available} onClick={()=>void save(true)}>Enable morning brief</Button><Button variant="outline" disabled={locked||!zone||!q.data?.setting?.enabled} onClick={()=>void save(false)}>Pause morning brief</Button>{uncertain&&<Button variant="outline" onClick={async()=>{const r=await q.refetch();if(r.isSuccess){setUncertain(false);setNotice('Review current settings.');}}}>Reload</Button>}</div><p role="status">{notice}</p></Card>;
}
