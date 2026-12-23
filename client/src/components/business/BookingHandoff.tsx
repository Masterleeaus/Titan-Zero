import {useRef,useState,type FormEvent} from "react";
import {useQuery,useQueryClient} from "@tanstack/react-query";
import {z} from "zod";
import {apiRequest} from "@/lib/queryClient";
import {AuthStorage} from "@/lib/auth-storage";
import {checkedWorkspaceAuthorization} from "@/lib/workspace-company-request";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {Textarea} from "@/components/ui/textarea";
import {customerPath,customerSearchPath} from "@/lib/customer-directory";
import {recordHref} from "@/lib/business-record-links";
import {quoteMoney} from "@/lib/business-quote-form";
import {bookingHandoffPath,checkedBookingHandoff,currentHandoff,bindingRequest,checkedBindingReceipt,canDraftBookingQuote,bookingQuoteRequest,checkedBookingQuoteReceipt} from "@/lib/booking-handoff";
import type {Booking} from "@/lib/business-booking-form";
type Scope={companyId:string;actorId:string};
const selectStyle="h-10 w-full rounded border bg-background px-2";
const uid=z.string().uuid();
const contact=z.object({id:uid,companyId:uid,name:z.string().min(1).max(200),email:z.string().nullable(),phone:z.string().nullable()});
const property=z.object({id:uid,companyId:uid,clientId:uid,name:z.string().nullable(),address:z.string()});
const customerDetail=contact.extend({properties:z.array(property)});
function authorize(s:Scope){checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),s.companyId,s.actorId);}
async function request(s:Scope,method:"GET"|"POST",path:string,body?:unknown){
 authorize(s);
 const result=await(await apiRequest(method,path,body,{expectedCompanyId:s.companyId,expectedActorId:s.actorId})).json();
 authorize(s);
 return result.data;
}
function detail(raw:unknown,s:Scope,id:string){
 const d=customerDetail.parse(raw);
 if(d.id!==id||d.companyId!==s.companyId||d.properties.some(p=>p.companyId!==s.companyId||p.clientId!==id)||new Set(d.properties.map(p=>p.id)).size!==d.properties.length)throw Error("Customer or property scope changed.");
 return d;
}
const errorText=(e:unknown)=>e instanceof Error?e.message:"Unable to verify the booking handoff.";
function Notice({error}:{error:unknown}){return error?<p role="alert" className="text-sm">{errorText(error)}</p>:null;}
function contactLabel(c:{name?:string|null;email?:string|null;phone?:string|null}){
 return [c.name,c.email,c.phone].filter(Boolean).join(" · ")||"Contact unavailable";
}
const fresh={staleTime:0,gcTime:0,retry:false,refetchOnWindowFocus:"always",refetchOnMount:"always"} as const;
export function BookingHandoff({scope,booking,disabled}:{scope:Scope;booking:Omit<Booking,"calendarId">;disabled:boolean}){
 const [open,setOpen]=useState(false);
 return <div className="space-y-2"><Button type="button" variant="outline" disabled={disabled&&!open} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?"Close customer and quote handoff":"Customer and quote handoff"}</Button>
  {open&&<Handoff key={scope.companyId+":"+scope.actorId+":"+booking.id+":"+booking.version} scope={scope} booking={booking} disabled={disabled}/>}</div>;
}
function Handoff({scope,booking,disabled}:{scope:Scope;booking:Omit<Booking,"calendarId">;disabled:boolean}){
 const cache=useQueryClient(),working=useRef(false);
 const [search,setSearch]=useState(""),[selected,setSelected]=useState(""),[site,setSite]=useState(""),[reviewedSnapshot,setReviewedSnapshot]=useState("");
 const [tax,setTax]=useState(""),[notes,setNotes]=useState("");
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[error,setError]=useState<unknown>(null);
 const handoff=useQuery({...fresh,queryKey:["booking-handoff",scope.companyId,scope.actorId,booking.id],queryFn:async()=>checkedBookingHandoff(await request(scope,"GET",bookingHandoffPath(booking.id,"handoff")),scope.companyId,booking.id)});
 const view=handoff.isSuccess&&!handoff.isFetching?handoff.data:null;
 const customers=useQuery({...fresh,queryKey:["handoff-customers",scope.companyId,scope.actorId,search],enabled:!!view&&!view.binding&&search.trim().length>0,queryFn:async()=>{
  const rows=z.array(contact).max(100).parse(await request(scope,"GET",customerSearchPath(search)));
  if(rows.some(c=>c.companyId!==scope.companyId)||new Set(rows.map(c=>c.id)).size!==rows.length)throw Error("Customer directory changed.");
  return rows;
 }});
 const customerId=view?.binding?.clientId??selected;
 const customer=useQuery({...fresh,queryKey:["handoff-customer",scope.companyId,scope.actorId,customerId],enabled:!!customerId,queryFn:async()=>detail(await request(scope,"GET",customerPath(customerId)),scope,customerId)});
 const matched=customer.isSuccess&&!customer.isFetching?customer.data:null;
 const selectedProperty=matched?.properties.find(p=>p.id===site);
 const reviewSnapshot=matched&&(!site||selectedProperty)?JSON.stringify([matched.id,matched.name,matched.email,matched.phone,selectedProperty?.id??null,selectedProperty?.name??null,selectedProperty?.address??null]):"";
 const verified=!!reviewSnapshot&&reviewedSnapshot===reviewSnapshot;
 const bindingSite=view?.binding?.propertyId??site;
 const current=!!view&&currentHandoff(view,booking);
 const blocked=disabled||busy||!current||handoff.isFetching;
 const refresh=async()=>{
  const result=await handoff.refetch();
  if(!result.isSuccess)throw Error("Booking handoff could not be refreshed.");
  await cache.invalidateQueries({queryKey:["business-quotes",scope.companyId]});
 };
 async function mutate(work:()=>Promise<string>){
  if(blocked||working.current)return;
  working.current=true;setBusy(true);setError(null);setNotice("");
  try{
   let confirmed=false;
   try{authorize(scope);const message=await work();confirmed=true;setNotice(message);}
   catch(e){setError(new Error(`${errorText(e)} Review the exact refreshed handoff before trying again.`));}
   try{await refresh();}catch(e){setError(new Error(confirmed?"Save confirmed. Refresh the booking handoff before continuing.":errorText(e)));}
  }finally{working.current=false;setBusy(false);}
 }
 function bind(e:FormEvent){e.preventDefault();if(!view||!matched||matched.id!==selected||!verified||(site&&!matched.properties.some(p=>p.id===site)))return;
  void mutate(async()=>{const input=bindingRequest(view,selected,site||null,verified);const reply=checkedBindingReceipt(await request(scope,"POST",bookingHandoffPath(booking.id,"customer-binding"),input),view,input,scope.actorId);setReviewedSnapshot("");return reply.created?"Customer binding recorded. Review before creating a quote.":"Existing verified customer binding confirmed.";});
 }
 function draft(e:FormEvent){e.preventDefault();if(!view||!matched||matched.id!==view.binding?.clientId||(view.binding.propertyId&&!matched.properties.some(p=>p.id===view.binding?.propertyId)))return;
  void mutate(async()=>{const input=bookingQuoteRequest(view,tax,notes);const saved=checkedBookingQuoteReceipt(await request(scope,"POST",bookingHandoffPath(booking.id,"quote"),input),view,input);return saved.created?"Draft quote created. Nothing has been sent or approved.":"Existing linked quote confirmed.";});
 }
 try{authorize(scope);}catch(e){return <Notice error={e}/>;}
 return <section aria-label="Booking customer and quote handoff" className="space-y-3 rounded border p-3">
  <h3 className="font-semibold">Booking to quote</h3>
  <Notice error={handoff.error}/><Notice error={error}/>
  {notice&&<p role="status" className="text-sm">{notice}</p>}
  {handoff.isFetching&&<p role="status">Checking canonical booking…</p>}
  {!view&&<Button type="button" variant="outline" disabled={busy||handoff.isFetching} onClick={()=>void handoff.refetch()}>Refresh handoff</Button>}
  {view&&!current&&<p role="alert">Booking changed. Refresh the bookings list before making another change.</p>}
  {view&&<><p className="text-sm"><strong>Booking contact:</strong> {contactLabel(view.contact)}</p>
   <p className="text-xs text-muted-foreground">Review the visitor's contact against the CRM record; this is not automatic identity matching.</p>
   {view.binding?<div className="space-y-2"><h4 className="font-medium">Verified CRM customer</h4><Notice error={customer.error}/>
    {matched&&<><p className="text-sm">{contactLabel(matched)}</p><p className="text-sm">{bindingSite?matched.properties.find(p=>p.id===bindingSite)?.address??"Property unavailable":"No property selected"}</p>{recordHref("customer",matched.id,scope.companyId)&&<a className="text-sm underline" href={recordHref("customer",matched.id,scope.companyId)!}>Open customer</a>}</>}
   </div>:<form aria-label="Verify booking customer" className="space-y-3" onSubmit={bind}>
    <fieldset className="space-y-2" disabled={blocked||view.status!=="confirmed"}>
      <Label className="grid gap-1">Find CRM customer<Input maxLength={120} value={search} onChange={e=>{setSearch(e.target.value);setSelected("");setSite("");setReviewedSnapshot("");}} placeholder="Name, email or phone"/></Label>
      <Notice error={customers.error}/>{customers.isFetching&&<p role="status">Searching customers…</p>}
      <Label className="grid gap-1">Customer<select className={selectStyle} value={selected} required disabled={customers.isFetching} onChange={e=>{setSelected(e.target.value);setSite("");setReviewedSnapshot("");}}><option value="">Select customer</option>{(customers.isSuccess&&!customers.isFetching?customers.data:[]).map(c=><option key={c.id} value={c.id}>{contactLabel(c)}</option>)}</select></Label>
      <Notice error={customer.error}/>
      {matched&&<><p className="text-sm">CRM contact: {contactLabel(matched)}</p><Label className="grid gap-1">Service property (optional)<select className={selectStyle} value={site} onChange={e=>{setSite(e.target.value);setReviewedSnapshot("");}}><option value="">No property</option>{matched.properties.map(p=><option key={p.id} value={p.id}>{p.address}</option>)}</select></Label></>}
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={verified} disabled={!matched} onChange={e=>setReviewedSnapshot(e.target.checked?reviewSnapshot:"")}/>I verified the booking contact against this CRM customer and selected service property.</label>
      <Button type="submit" disabled={!verified||!matched||matched.id!==selected||blocked}>Confirm customer binding</Button>
    </fieldset>
    <p className="text-xs text-muted-foreground">No matching CRM record? Add it in <a className="underline" href="/app/customers">Customers</a>, then return here. The binding is immutable; do not guess.</p>
   </form>}
   {view.latestQuote?<div className="space-y-1 rounded border p-2"><p className="text-sm">Linked quote · {view.latestQuote.status} · booking v{view.latestQuote.bookingVersion}</p>
    {recordHref("quote",view.latestQuote.id,scope.companyId)&&<Button asChild variant="outline"><a href={recordHref("quote",view.latestQuote.id,scope.companyId)!}>Open exact linked quote</a></Button>}
    {view.latestQuote.workOrderId&&recordHref("job",view.latestQuote.workOrderId,scope.companyId)&&<a className="block text-sm underline" href={recordHref("job",view.latestQuote.workOrderId,scope.companyId)!}>Open linked job</a>}
    {view.latestQuote.bookingVersion!==view.version&&<p className="text-xs">Booking version changed. Use the linked quote's existing replacement/reconciliation workflow.</p>}
   </div>:view.binding&&<form aria-label="Draft booking quote" className="space-y-2" onSubmit={draft}><fieldset className="space-y-2" disabled={blocked||!canDraftBookingQuote(view)||!matched||!!(view.binding.propertyId&&!matched.properties.some(p=>p.id===view.binding?.propertyId))}>
    <p className="text-sm">Booking subtotal: {view.priceCents===null?"Unavailable":quoteMoney(view.priceCents,view.currency)}. Service and times are fixed by the confirmed booking.</p>
    <Label className="grid gap-1">Tax percentage (enter 0 if none)<Input required inputMode="decimal" value={tax} onChange={e=>setTax(e.target.value)} maxLength={6}/></Label>
    <Label className="grid gap-1">Quote notes (optional)<Textarea value={notes} maxLength={4000} onChange={e=>setNotes(e.target.value)}/></Label>
    <Button type="submit" disabled={blocked||!canDraftBookingQuote(view)||!matched}>Create linked draft quote</Button>
    <p className="text-xs text-muted-foreground">Draft only. Record customer approval in Quotes before creating a job or invoice.</p>
   </fieldset></form>}
  </>}
 </section>;
}
