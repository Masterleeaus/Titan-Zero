import {useEffect,useState} from 'react';
import {useMutation,useQuery} from '@tanstack/react-query';
import {useTranslation} from 'react-i18next';
import {ShieldCheck} from 'lucide-react';
import {Card} from '@/components/ui/card';
import {ApiError,apiRequest,queryClient} from '@/lib/queryClient';
import {Button} from '@/components/ui/button';
import type {AutonomyProgressRow} from '@shared/earned-autonomy-dashboard';
import {AuthStorage} from '@/lib/auth-storage';
import {workspaceActorId,checkedWorkspaceAuthorization} from '@/lib/workspace-company-request';
import {autonomyProgressKey,grantAutonomy,readAutonomyProgress,revokeAutonomy} from '@/lib/autonomy-progress-api';
type Companies={activeCompanyId:string|null;companies:{id:string;role:string|null}[]};
export function AutonomyProgressCard(){
 const companies=useQuery({
  queryKey:['/api/auth/companies'],
  queryFn:async()=>{const res=await apiRequest('GET','/api/auth/companies');return res.json() as Promise<Companies>;},
  retry:false,staleTime:0,refetchOnMount:'always',refetchOnWindowFocus:true
 });
 if(!companies.isSuccess)return null;
 const active=companies.data.companies.find(c=>c.id===companies.data.activeCompanyId&&c.role==='owner');
 if(!active)return null;
 try{
  const actor=workspaceActorId(AuthStorage.getAuthHeader(),active.id);
  return <ProgressView key={active.id+':'+actor} companyId={active.id} actorId={actor}/>;
 }catch{return null;}
}
function ProgressView({companyId,actorId}:{companyId:string;actorId:string}){
 const {t}=useTranslation();
 const [valid,setValid]=useState(true);
 function verify(){checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);}
 useEffect(()=>{
  const sync=()=>{try{verify();setValid(true);}catch{setValid(false);}};
  sync();window.addEventListener('storage',sync);window.addEventListener('focus',sync);
  return()=>{window.removeEventListener('storage',sync);window.removeEventListener('focus',sync);};
 },[companyId,actorId]);
 const query=useQuery({queryKey:autonomyProgressKey(companyId,actorId),enabled:valid,
  queryFn:async()=>{verify();const data=await readAutonomyProgress({expectedCompanyId:companyId,expectedActorId:actorId});verify();return data;},
  retry:false,staleTime:0,refetchOnMount:'always',refetchOnWindowFocus:true});
 // #489: owner grant and revoke. Each re-reads the card afterwards, because the server decides what holds.
 const scope={expectedCompanyId:companyId,expectedActorId:actorId};
 const change=useMutation({
  mutationFn:async({row,kind}:{row:AutonomyProgressRow;kind:'grant'|'revoke'})=>{verify();
   if(kind==='grant')await grantAutonomy(row,scope);else await revokeAutonomy(row,scope);verify();},
  onSettled:()=>{void queryClient.invalidateQueries({queryKey:autonomyProgressKey(companyId,actorId)});},
 });
 if(!valid)return null;
 try{verify();}catch{return null;}
 if(query.isError&&query.error instanceof ApiError&&query.error.status===403)return null;
 return <Card className="p-4 space-y-3" data-testid="card-autonomy-progress">
  <div className="flex gap-2 items-start">
   <ShieldCheck className="h-5 w-5 mt-0.5 text-primary"/>
   <div><h2 className="font-medium">{t('approvals.autonomy.title',{defaultValue:'Earned trust and autonomy'})}</h2>
    <p className="text-sm text-muted-foreground">{t('approvals.autonomy.advisory',{defaultValue:'Independent evidence and supervised work are reviewed here. Only your own grant lets a team act without asking, and never for money.'})}</p></div>
  </div>
  {query.isLoading?<p className="text-sm">{t('approvals.autonomy.loading',{defaultValue:'Checking supervision records…'})}</p>:
   query.isError||!query.data?<p role="alert" className="text-sm text-muted-foreground">{t('approvals.autonomy.error',{defaultValue:'Trust review could not be loaded.'})}</p>:
   query.data.state==='unavailable'?<p className="text-sm text-muted-foreground">{t('approvals.autonomy.unavailable',{defaultValue:'Trust evidence storage is not active yet. No verified progress is available.'})}</p>:
   query.data.rows.length===0?<p className="text-sm text-muted-foreground">{t('approvals.autonomy.empty',{defaultValue:'No supervision evidence has been recorded.'})}</p>:
   <div className="space-y-3">{query.data.rows.map(row=><div key={row.id} className="rounded-md border p-3 space-y-2">
    <div className="flex flex-wrap justify-between gap-2 text-sm"><span className="font-medium break-all">{row.domain} · {row.action}</span>
    <span className="text-muted-foreground">{t('approvals.autonomy.status.'+row.status,{defaultValue:({supervised:'Under supervision',qualified_for_review:'Evidence ready for review',not_active:'Supervision inactive',unclassified:'Effect not classified'})[row.status]})}</span></div>
    <div className="grid gap-2 sm:grid-cols-2 text-xs">
     <label>{t('approvals.autonomy.outputs',{defaultValue:'Independently verified outputs'})} {row.verifiedOutputs}/{query.data.requiredOutputs}
      <progress className="block w-full" value={Math.min(row.verifiedOutputs,query.data.requiredOutputs)} max={query.data.requiredOutputs}/></label>
     <label>{t('approvals.autonomy.days',{defaultValue:'Observed supervision days'})} {row.observedDays}/{query.data.requiredDays}
      <progress className="block w-full" value={Math.min(row.observedDays,query.data.requiredDays)} max={query.data.requiredDays}/></label>
    </div>
    <p className="text-xs text-muted-foreground">{t('approvals.autonomy.history',{defaultValue:'Historical outcomes: {{total}} · Current contradictions: {{bad}}',total:row.historicalOutputs,bad:row.contradictedOutputs})}</p>
    {row.offer&&<div className="flex flex-wrap items-center gap-2" data-testid={'autonomy-offer-'+row.id}>
     <p className="text-xs">{t('approvals.autonomy.offer',{defaultValue:'This team can send these emails without asking you first for up to {{days}} days or {{count}} emails, whichever comes first. Every email still carries its notice, and money always needs your approval.',days:row.offer.maxDays,count:row.offer.maxActions})}</p>
     <Button size="sm" disabled={change.isPending} onClick={()=>change.mutate({row,kind:'grant'})} data-testid={'button-autonomy-grant-'+row.id}>
      {t('approvals.autonomy.grant',{defaultValue:'Allow for {{days}} days',days:row.offer.maxDays})}</Button>
    </div>}
    {row.grant&&<div className="flex flex-wrap items-center gap-2" data-testid={'autonomy-grant-'+row.id}>
     <p className="text-xs">{t('approvals.autonomy.granted',{defaultValue:'Sending without asking until {{until}}: {{used}} of {{count}} emails used.',until:new Date(row.grant.expiresAt).toLocaleDateString(),used:row.grant.usedActions,count:row.grant.maxActions})}</p>
     <Button size="sm" variant="outline" disabled={change.isPending} onClick={()=>change.mutate({row,kind:'revoke'})} data-testid={'button-autonomy-revoke-'+row.id}>
      {t('approvals.autonomy.revoke',{defaultValue:'Ask me again first'})}</Button>
    </div>}
    {change.isError&&<p role="alert" className="text-xs text-destructive">{t('approvals.autonomy.changeFailed',{defaultValue:'That change could not be made. The card shows what holds now.'})}</p>}
   </div>)}</div>}
  {query.data?.truncated&&<p className="text-xs text-muted-foreground">{t('approvals.autonomy.truncated',{defaultValue:'Showing the first 20 recorded scopes; further scopes exist.'})}</p>}
 </Card>;
}
