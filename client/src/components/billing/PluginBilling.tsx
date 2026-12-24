import {useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {apiRequest} from '@/lib/queryClient';
import {AuthStorage} from '@/lib/auth-storage';
import {workspaceActorId,checkedWorkspaceAuthorization} from '@/lib/workspace-company-request';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
type Tier='assistant'|'agent_team';
// Historical protocol receipt values only; never display as sale offers or infer a new plan price.
const legacyReceiptExpectedMonthlyAud={assistant:79,agent_team:199} as const;
type Site={connection_id:string;label:string;pairing_revision:string;assistant:boolean|null;team:boolean|null};
type Plans={companyId:string;actorId:string;options:Array<{tier:Tier;monthlyAud:number;available:boolean;funding:string}>;sites:Site[];subscription:null|{tier:Tier;connectionId:string;pairingRevision:string;status:string;originalPayer:boolean;cancelAtPeriodEnd:boolean};pending:Request|null;pendingOriginalPayer:boolean;reviewRequired:boolean};
type CompanyList={activeCompanyId:string|null;companies:Array<{id:string;role:string|null}>};
type Request={tier:Tier;connectionId:string;pairingRevision:string;expectedMonthlyAud:number;consent:true;requestId:string};
const isTier=(x:unknown):x is Tier=>x==='assistant'||x==='agent_team';
const validSite=(x:Site)=>typeof x.connection_id==='string'&&typeof x.pairing_revision==='string';
function checked(data:Plans,companyId:string,actorId:string){
 if(data.companyId!==companyId||data.actorId!==actorId||!Array.isArray(data.options)||data.options.length>2||new Set(data.options.map(x=>x.tier)).size!==data.options.length||data.options.some(x=>!x||!isTier(x.tier)||x.monthlyAud!==legacyReceiptExpectedMonthlyAud[x.tier]||x.funding!=='byok'||x.available!==true)||!Array.isArray(data.sites)||data.sites.some(x=>!validSite(x)))throw Error('Unverified plugin plans');
 if(typeof data.pendingOriginalPayer!=='boolean')throw Error('Invalid pending ownership');
 if(data.subscription&&(typeof data.subscription.originalPayer!=='boolean'||!isTier(data.subscription.tier)||typeof data.subscription.connectionId!=='string'||typeof data.subscription.pairingRevision!=='string'))throw Error('Invalid subscription');return data;
}
export function PluginBilling(){
 const q=useQuery({queryKey:['/api/auth/companies'],queryFn:async()=>(await apiRequest('GET','/api/auth/companies')).json() as Promise<CompanyList>,retry:false,staleTime:0,refetchOnMount:'always',refetchOnWindowFocus:true});
 if(q.isFetching)return <p>Checking business ownership…</p>;
 const co=q.data?.companies.find(c=>c.id===q.data?.activeCompanyId&&c.role==='owner');
 if(!co)return <Card className="p-6">Sign in as the owner of your connected business to manage Scheduling &amp; Enquiries AI plans.</Card>;
 try{const actor=workspaceActorId(AuthStorage.getAuthHeader(),co.id);return <OwnerBilling key={co.id+':'+actor} companyId={co.id} actorId={actor}/>;}catch{return <p>Business session unavailable.</p>;}
}
function OwnerBilling({companyId,actorId}:{companyId:string;actorId:string}){
 const key=['plugin-plans',companyId,actorId],cache=useQueryClient(),scope={expectedCompanyId:companyId,expectedActorId:actorId};
 const verify=()=>checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);
 const query=useQuery({queryKey:key,queryFn:async()=>{verify();const response=await apiRequest('GET','/api/stripe/plugin-plans',undefined,scope);const value=checked(await response.json() as Plans,companyId,actorId);verify();return value;},retry:false,staleTime:0,refetchOnWindowFocus:true});
 const [site,setSite]=useState(''),[consent,setConsent]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const [pending,setPending]=useState<{action:string;request:Request}|null>(null);
 const data=query.data,selected=data?.sites.find(x=>x.connection_id===(site||data.pending?.connectionId));
 const fresh=query.isSuccess&&!query.isFetching;
 const offers=fresh?data?.options??[]:[];
 async function submit(action:'checkout'|'downgrade'|'cancel'|'expire',tier:Tier){
  if(busy||!data||!fresh||!consent)return;
  if(action==='checkout'&&data.pending&&!data.pendingOriginalPayer)return;
  const offer=offers.find(x=>x.tier===tier&&x.available===true);
  if((action==='checkout'||action==='downgrade')&&!offer)return;
  const connection=action==='expire'&&data.pending?{id:data.pending.connectionId,rev:data.pending.pairingRevision}:action==='cancel'&&data.subscription?{id:data.subscription.connectionId,rev:data.subscription.pairingRevision}:selected?{id:selected.connection_id,rev:selected.pairing_revision}:null;
  if(!connection)return;
  const prior=pending??(action==='checkout'&&data.pending?{action,request:data.pending}:null);
  if(prior&&action!=='expire'&&(prior.action!==action||prior.request.tier!==tier||prior.request.connectionId!==connection.id||prior.request.pairingRevision!==connection.rev)){setNotice('Previous request unconfirmed; retry that exact request or contact support.');return;}
  const request=action==='expire'&&data.pending?data.pending:prior?.request??{tier,connectionId:connection.id,pairingRevision:connection.rev,expectedMonthlyAud:offer?.monthlyAud??legacyReceiptExpectedMonthlyAud[tier],consent:true,requestId:crypto.randomUUID()};
  setPending({action,request});setBusy(true);setNotice('');
  try{verify();const res=await apiRequest('POST',`/api/stripe/plugin-${action}`,request,scope);const receipt=await res.json();verify();if(receipt.companyId!==companyId||receipt.actorId!==actorId)throw Error('Unverified scope');
   if(action==='checkout'){if(receipt.requestId!==request.requestId||typeof receipt.url!=='string'||!receipt.url.startsWith('https://checkout.stripe.com/'))throw Error('Unverified checkout');window.location.assign(receipt.url);return;}
   if(action==='expire'&&(receipt.expired!==true||receipt.requestId!==request.requestId)||action==='cancel'&&receipt.cancelAtPeriodEnd!==true||action==='downgrade'&&(receipt.tier!=='assistant'||receipt.monthlyAud!==offer?.monthlyAud))throw Error('Unverified billing receipt');
   setPending(null);setConsent(false);setNotice(action==='expire'?'Pending checkout expired. No subscription was activated.':action==='cancel'?'Cancellation confirmed for the end of the current billing period.':'Assistant downgrade confirmed. Review the existing contract terms in Billing.');await cache.invalidateQueries({queryKey:key});
  }catch{setNotice('Billing request not confirmed. Do not create another; retry the same request or contact support.');}finally{setBusy(false);}
 }
 return <div className="space-y-4"><h1 className="text-2xl font-semibold">Scheduling &amp; Enquiries Manager plans</h1><p>Free remains local. Paid offers appear only when Titan Zero confirms availability. Existing subscriptions and unfinished checkout receipts can still be managed here.</p>
 {query.isError&&<Card className="p-4">Plan options unavailable; no payment was requested.</Card>}
 {data&&<>{data.reviewRequired&&<Card className="p-4">A paid or refunded checkout requires billing support review. Access from that receipt is not automatically enabled or reactivated.</Card>}<Card className="p-4 space-y-3">{offers.length===0&&<p role="status">New subscriptions are unavailable. No new price or payment is requested.</p>}<h2>Choose a connected site</h2><select value={site||data.pending?.connectionId||''} disabled={busy||!!pending||!!data.pending} onChange={e=>{setSite(e.target.value);setConsent(false);}} aria-label="Connected site"><option value="">Select a site</option>{data.sites.map(x=><option key={x.connection_id} value={x.connection_id}>{x.label}</option>)}</select>{offers.length>0&&<p>Grant the selected site's Assistant or Team access in Titan Zero's connected site settings before selecting an available paid plan.</p>}
 <label className="flex gap-2"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)} disabled={busy}/>I authorize this billing request for my business. For available purchases, I have reviewed the displayed price and customer-funded AI terms.</label>
 {data.subscription?<><p>Current subscription: {data.subscription.tier==='agent_team'?'Agent Team':'Assistant'} ({data.subscription.status}). {data.subscription.cancelAtPeriodEnd?'Ends at current billing period.':''}</p>{!data.subscription.originalPayer&&<p>Billing was established by another owner. If the original payer is no longer an owner, paid AI access may be unavailable while billing remains active. Paid access is not automatically transferred. Cancellation is available; contact billing support to review access and billing.</p>}{data.subscription.originalPayer&&data.subscription.tier==='agent_team'&&offers.find(x=>x.tier==='assistant')?.available&&<Button disabled={busy||!consent||!selected?.assistant} onClick={()=>void submit('downgrade','assistant')}>Downgrade to Assistant A${offers.find(x=>x.tier==='assistant')!.monthlyAud}/month</Button>}<Button variant="outline" disabled={busy||!fresh||!consent||data.subscription.cancelAtPeriodEnd} onClick={()=>void submit('cancel',data.subscription!.tier)}>Cancel at period end</Button></>:offers.map(x=><Button key={x.tier} disabled={busy||!consent||!x.available||(!!data.pending&&(!data.pendingOriginalPayer||data.pending.tier!==x.tier))||!(selected?.assistant&&(x.tier==='assistant'||selected.team))} onClick={()=>void submit('checkout',x.tier)}>{x.tier==='assistant'?'Assistant':'Agent Team'} A${x.monthlyAud}/month{x.available?'':' (not open for sales)'}</Button>)}{data.pending&&!data.pendingOriginalPayer&&<p>A previous owner has an unfinished checkout. Expire it before starting a new request.</p>}{data.pending&&<Button variant="outline" disabled={busy||!fresh||!consent} onClick={()=>void submit('expire',data.pending!.tier)}>Expire pending checkout</Button>}<p role="status">{notice}</p></Card><a href="/app/settings?tab=ai-budget">Manage AI budget and provider key</a></>}
 </div>;
}
