import { useEffect, useRef, useState, type FormEvent } from "react";
import { linkedRecord, invoiceQuoteHref, linkedBookingQuote, quotesForBooking } from "@/lib/business-record-links";
import { BusinessRecordLink } from "@/components/business/BusinessRecordLink";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization, workspaceActorId } from "@/lib/workspace-company-request";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { customerPath, customerSearchPath, propertiesPath, scopedRows, canRemoveCustomer, type Customer, type CustomerDetail, type Property } from "@/lib/customer-directory";
import { servicesPath, rateText, type Service } from "@/lib/business-service-form";
import { quotesPath, multilineQuotesPath, quotePath, emptyQuote, quotePayload, multilineQuotePayload, quoteActions, canCreateLinkedJob, canConfirmQuoteStatus, jobTitle, quoteMoney, quoteDetailPath, checkedReissuePreview, checkedQuoteOwnerContext, quoteOwnerReviewMatches, checkedQuoteJobReceipt, type ReissuePreview, quoteRetryKey, readQuoteRetry, clearQuoteRetry, executeQuoteAttempt, type Quote, type QuoteFields, type QuoteLineFields, type QuoteRequest, type QuoteStatus } from "@/lib/business-quote-form";

type CompanyList = { activeCompanyId: string | null; companies: Array<{ id: string; name: string | null; role: string | null }> };
type Operation = { kind: "create"; request: QuoteRequest; retry: boolean } | { kind: "status"; id: string; status: Exclude<QuoteStatus,"draft"> } | { kind: "job"; id: string; title: string } | {kind:"reissue";id:string;version:number};
type Scope={companyId:string;actorId:string};
function authorize(s:Scope){checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),s.companyId,s.actorId);}
async function read<T>(path: string,scope?:Scope): Promise<T> {
  if(scope)authorize(scope);
  const result=await (await apiRequest("GET",path,undefined,scope?{expectedCompanyId:scope.companyId,expectedActorId:scope.actorId}:undefined)).json() as T;
  if(scope)authorize(scope);
  return result;
}
function loadQuoteRetry(s:Scope):{pending:QuoteRequest|null;error:string|null}{
  try{
    authorize(s);
    if(!navigator.locks)throw Error("Quote creation requires a secure browser with Web Locks.");
    return {pending:readQuoteRetry(s.companyId,s.actorId,localStorage),error:null};
  }catch(e){return {pending:null,error:e instanceof Error?e.message:"Quote retry storage unavailable."};}
}
function ErrorNotice({ error }: { error: unknown }) { return error ? <p role="alert" className="rounded border border-destructive p-3 text-sm text-destructive">{error instanceof Error ? error.message : "Request failed."}</p> : null; }
const selectStyle="h-11 w-full rounded-md border bg-background px-3";
const canonicalLookup = { staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: "always" } as const;
const actionLabels = { sent: "Record as sent", approved: "Record approval", declined: "Record decline", expired: "Mark expired" } as const;
function QuoteForm({ companyId, actorId, submit, pending, busy, retry, discard }: { companyId: string; actorId:string; submit: (request: QuoteRequest) => void; pending: QuoteRequest | null; busy: boolean; retry: () => void; discard: () => void }) {
  const [fields,setFields]=useState(emptyQuote);
  const [multi,setMulti]=useState(false);
  const newLine=():QuoteLineFields=>({id:crypto.randomUUID(),serviceId:"",duration:"",quantity:"1",discountPercent:"0",taxPercent:"0"});
  const [lines,setLines]=useState<QuoteLineFields[]>(()=>[newLine()]);
  const [quoteDiscount,setQuoteDiscount]=useState("0");
  const editLine=(id:string,patch:Partial<QuoteLineFields>)=>setLines(prev=>prev.map(l=>l.id===id?{...l,...patch}:l));
  const [search,setSearch]=useState("");
  const [chosenCustomer,setChosenCustomer]=useState<Customer|null>(null);
  const [error,setError]=useState<Error|null>(null);
  const [creationKey]=useState(()=>crypto.randomUUID());
  const customers=useQuery({...canonicalLookup,queryKey:["quote-customers",companyId,actorId,search],queryFn:async()=>scopedRows((await read<{data:Customer[]}>(customerSearchPath(search),{companyId,actorId})).data,companyId),retry:false});
  const properties=useQuery({...canonicalLookup,queryKey:["quote-properties",companyId,actorId,fields.clientId],enabled:!!fields.clientId,queryFn:async()=>{
    const rows=scopedRows((await read<{data:Property[]}>(propertiesPath(fields.clientId),{companyId,actorId})).data,companyId);
    if(rows.some(p=>p.clientId!==fields.clientId))throw new Error("Property does not belong to this customer.");
    return rows;
  },retry:false});
  const services=useQuery({...canonicalLookup,queryKey:["quote-services",companyId,actorId],queryFn:async()=>scopedRows((await read<{data:Service[]}>(servicesPath,{companyId,actorId})).data,companyId).filter(s=>s.active),retry:false});
  const selectedService=services.data?.find(s=>s.id===fields.serviceId);
  const selectedLines=lines.map(l=>services.data?.find(s=>s.id===l.serviceId));
  const multiReady=selectedLines.every(Boolean)&&new Set(selectedLines.map(s=>s?.currency)).size===1;
  const lookupPending=customers.isFetching||services.isFetching||(!!fields.clientId&&properties.isFetching);
  const lookupFailed=customers.isError||services.isError||properties.isError;
  const edit=(key:keyof QuoteFields,value:string)=>setFields(prev=>({...prev,[key]:value}));
  const save=(event:FormEvent)=>{
    event.preventDefault();setError(null);
    if(busy||pending||lookupPending||lookupFailed)return;
    try {
      if(!chosenCustomer || chosenCustomer.id!==fields.clientId || (multi?!multiReady:!selectedService) || (fields.propertyId && !properties.data?.some(p=>p.id===fields.propertyId)))throw new Error("Select records from the current company.");
      submit(multi?multilineQuotePayload(fields,lines,quoteDiscount,creationKey):quotePayload(fields,creationKey));
    } catch(e) { setError(e instanceof Error?e:new Error("Invalid quote")); }
  };
  return <form onSubmit={save} className="space-y-4">
    <fieldset disabled={busy||pending!==null} className="space-y-4 disabled:opacity-70">
      <Label className="grid gap-2">Find customer<Input className="h-11" maxLength={120} value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search by name, email or phone"/></Label>
      <ErrorNotice error={customers.error}/>
      <Label className="grid gap-2">Customer<select className={selectStyle} required value={fields.clientId} onChange={e=>{const row=customers.data?.find(c=>c.id===e.target.value)??null;setChosenCustomer(row);setFields(p=>({...p,clientId:row?.id??"",propertyId:""}));}}>
        <option value="">Select customer</option>
        {chosenCustomer&&!customers.data?.some(c=>c.id===chosenCustomer.id)&&<option value={chosenCustomer.id}>{chosenCustomer.name}</option>}
        {(customers.data??[]).map(c=><option key={c.id} value={c.id}>{c.name}{c.email?" — "+c.email:""}</option>)}
      </select></Label>
      <ErrorNotice error={properties.error}/>
      <Label className="grid gap-2">Service property (optional)<select className={selectStyle} value={fields.propertyId} disabled={!fields.clientId||properties.isFetching} onChange={e=>edit("propertyId",e.target.value)}><option value="">No property</option>{(properties.data??[]).map(p=><option key={p.id} value={p.id}>{p.name?p.name+" — ":""}{p.address}</option>)}</select></Label>
      <ErrorNotice error={services.error}/>
      {import.meta.env.VITE_MULTILINE_QUOTES_ENABLED==="true"&&<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={multi} onChange={e=>setMulti(e.target.checked)}/>Multiple service lines and discounts</label>}
      {!multi?<>
      <Label className="grid gap-2">Service<select className={selectStyle} required value={fields.serviceId} onChange={e=>{const service=services.data?.find(s=>s.id===e.target.value);setFields(p=>({...p,serviceId:service?.id??"",duration:service?String(service.durationMinutes):""}));}}><option value="">Select active service</option>{(services.data??[]).map(s=><option key={s.id} value={s.id}>{s.name} — {s.currency} {rateText(s.rateCents)}{s.pricingMode==="hourly"?"/hr":" fixed"}</option>)}</select></Label>
      <div className="grid gap-4 sm:grid-cols-2">
        <Label className="grid gap-2">Duration (minutes)<Input className="h-11" type="number" min={5} max={480} step={1} required value={fields.duration} onChange={e=>edit("duration",e.target.value)}/></Label>
        <Label className="grid gap-2">Tax percentage (enter 0 if none)<Input className="h-11" inputMode="decimal" required placeholder="0" value={fields.taxPercent} onChange={e=>edit("taxPercent",e.target.value)}/></Label>
      </div>
</>:<div className="space-y-3">
        {lines.map((line,index)=><div key={line.id} className="space-y-3 rounded border p-3">
          <div className="flex items-center justify-between"><span className="font-medium">Line {index+1}</span><Button type="button" variant="outline" disabled={lines.length===1} onClick={()=>setLines(prev=>prev.filter(l=>l.id!==line.id))}>Remove</Button></div>
          <Label className="grid gap-2">Service<select className={selectStyle} required value={line.serviceId} onChange={e=>{const service=services.data?.find(s=>s.id===e.target.value);editLine(line.id,{serviceId:service?.id??"",duration:service?String(service.durationMinutes):""});}}><option value="">Select active service</option>{(services.data??[]).map(s=><option key={s.id} value={s.id}>{s.name} — {s.currency} {rateText(s.rateCents)}{s.pricingMode==="hourly"?"/hr":" fixed"}</option>)}</select></Label>
          <div className="grid gap-3 sm:grid-cols-2">
            <Label className="grid gap-2">Duration (minutes)<Input type="number" min={5} max={480} step={1} required value={line.duration} onChange={e=>editLine(line.id,{duration:e.target.value})}/></Label>
            <Label className="grid gap-2">Quantity<Input type="number" min={1} max={1000000} step={1} required value={line.quantity} onChange={e=>editLine(line.id,{quantity:e.target.value})}/></Label>
            <Label className="grid gap-2">Line discount %<Input required inputMode="decimal" value={line.discountPercent} onChange={e=>editLine(line.id,{discountPercent:e.target.value})}/></Label>
            <Label className="grid gap-2">Tax % (exclusive)<Input required inputMode="decimal" value={line.taxPercent} onChange={e=>editLine(line.id,{taxPercent:e.target.value})}/></Label>
          </div>
        </div>)}
        <Button type="button" variant="outline" disabled={lines.length>=200} onClick={()=>setLines(prev=>[...prev,newLine()])}>Add service line</Button>
        <Label className="grid gap-2">Additional quote-wide discount %<Input required inputMode="decimal" value={quoteDiscount} onChange={e=>setQuoteDiscount(e.target.value)}/></Label>
        <p className="text-sm text-muted-foreground">All lines must use the same currency. The server allocates quote discounts across lines before calculating tax.</p>
      </div>}
      <Label className="grid gap-2">Expiry (optional, local time)<Input className="h-11" type="datetime-local" value={fields.expiresAt} onChange={e=>edit("expiresAt",e.target.value)}/></Label>
      <Label className="grid gap-2">Quote notes<Textarea maxLength={4000} value={fields.notes} onChange={e=>edit("notes",e.target.value)}/></Label>
      <p className="text-sm text-muted-foreground">The server calculates the final amounts using the active catalogue price at creation and locks that snapshot. No quote is sent automatically.</p>
    </fieldset>
    <ErrorNotice error={error}/>
    {pending ? <div className="space-y-3 rounded border p-3"><p className="text-sm">A creation attempt is pending or uncertain. Its exact request is saved in this browser for the originating user. Retry it before starting another quote. Reconcile before clearing browser data or changing devices.</p><div className="flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={retry}>{busy?"Saving…":"Retry same quote"}</Button><Button type="button" variant="outline" disabled={busy} onClick={discard}>Check list and discard attempt</Button></div></div>
      : <Button type="submit" disabled={busy||lookupPending||lookupFailed||!chosenCustomer||(multi?!multiReady:!selectedService)}>Create draft quote</Button>}
  </form>;
}
function QuoteDetails({ quote, actorId, busy, perform, select }: { quote: Quote; actorId:string; busy: boolean; perform: (op: Operation) => void; select:(id:string)=>void }) {
  const [title,setTitle]=useState(quote.serviceName??quote.multilineSnapshot?.lines.map(l=>l.serviceName).join(", ").slice(0,200)??"");
  const [confirm,setConfirm]=useState<Exclude<QuoteStatus,"draft">|null>(null);
  const [confirmContext,setConfirmContext]=useState<string|null>(null);
  const [reissueReview,setReissueReview]=useState<ReissuePreview|null>(null);
  const [error,setError]=useState<Error|null>(null);
  const amount=(cents:number)=>quoteMoney(cents,quote.currency);
  const preview=useQuery({...canonicalLookup,queryKey:["booking-quote-reissue",quote.companyId,actorId,quote.id],enabled:!!quote.bookingId&&!quote.workOrderId,
    queryFn:async()=>checkedReissuePreview((await read<{data:ReissuePreview}>(quotePath(quote.id,"reissue"),{companyId:quote.companyId,actorId})).data,quote),retry:false});
  const reissueCurrent=!!reissueReview&&preview.isSuccess&&!preview.isFetching&&preview.data.eligible&&
    preview.data.latestQuoteId===quote.id&&JSON.stringify(preview.data)===JSON.stringify(reissueReview);
  const bookingStale=!!quote.bookingId&&!quote.workOrderId&&(!preview.isSuccess||preview.isFetching||preview.data.bookingStatus!=="confirmed"||preview.data.bookingVersion!==quote.bookingVersion||preview.data.latestQuoteId!==quote.id);
  const customer=useQuery({...canonicalLookup,queryKey:["quote-customer-detail",quote.companyId,actorId,quote.clientId,quote.propertyId],queryFn:async()=>checkedQuoteOwnerContext(quote,(await read<{data:CustomerDetail}>(customerPath(quote.clientId),{companyId:quote.companyId,actorId})).data),retry:false});
  const context=customer.isSuccess&&customer.isFetchedAfterMount&&!customer.isFetching?customer.data:null;
  const stale=bookingStale||!context;
  const contextKey=context?JSON.stringify(context):null;
  const confirmationStale=(confirm==="sent"||confirm==="approved")&&!quoteOwnerReviewMatches(confirmContext,context);
  return <Card className="space-y-4 p-4 md:p-6">
    <div className="flex flex-wrap justify-between gap-2"><h2 className="text-lg font-semibold">{quote.serviceName??(quote.multilineSnapshot?"Multi-service quote":"Existing quote")}</h2><span className="capitalize">{quote.status}</span></div>
    <p className="text-sm">{context?.customerName??"Customer "+quote.clientId}</p><ErrorNotice error={customer.error}/>
    {context&&<BusinessRecordLink kind="customer" id={quote.clientId} companyId={quote.companyId} disabled={busy}/> }
    {context?<p className="text-sm">Service property: {context.property?`${context.property.name?context.property.name+" — ":""}${context.property.address}${context.property.locality?", "+context.property.locality:""} (reference ${context.property.id})`:"No property selected"}</p>:<div className="space-y-1"><p role="status" className="text-sm">{customer.isFetching?"Checking customer and service property…":"Customer or service property unverified. Review the customer record before recording send or approval or creating a job."}</p><Button type="button" variant="outline" disabled={busy||customer.isFetching} onClick={()=>void customer.refetch()}>Refresh customer and property</Button></div>}
    <p className="text-xs break-all text-muted-foreground">Quote {quote.id}</p>
    <dl className="grid grid-cols-2 gap-2 text-sm"><dt>Subtotal</dt><dd className="text-right">{amount(quote.subtotalCents)}</dd><dt>Tax</dt><dd className="text-right">{amount(quote.taxCents)}</dd><dt className="font-semibold">Total</dt><dd className="text-right font-semibold">{amount(quote.totalCents)}</dd></dl>
    {quote.multilineSnapshot&&<div className="space-y-2"><h3 className="font-medium">Saved service lines</h3>{quote.multilineSnapshot.lines.map(l=><div key={l.id} className="rounded border p-3 text-sm"><div className="flex justify-between gap-2"><span>{l.quantity} × {l.serviceName}</span><strong>{amount(l.totalMinor)}</strong></div><p>{l.durationMinutes} minutes per unit · Tax {amount(l.taxMinor)}</p><p>Discounts {amount(l.lineDiscountMinor+l.quoteDiscountMinor)}</p></div>)}</div>}
    {quote.serviceVersion!==null&&<p className="text-sm text-muted-foreground">Immutable catalogue version {quote.serviceVersion} · {quote.durationMinutes} minutes</p>}
    {quote.expiresAt&&<p className="text-sm">Expires: {new Date(quote.expiresAt).toLocaleString()}</p>}
    {quote.notes&&<p className="whitespace-pre-wrap break-words text-sm">{quote.notes}</p>}
    {quote.supersedesQuoteId&&<Button variant="outline" disabled={busy} onClick={()=>select(quote.supersedesQuoteId!)}>View previous quote</Button>}
    {quote.bookingId&&!quote.workOrderId&&<div className="space-y-2 rounded border p-3">
      <ErrorNotice error={preview.error}/>
      {preview.isFetching&&<p>Checking current booking…</p>}
      {preview.isSuccess&&<>
        <p>Booking version {quote.bookingVersion} · Current {preview.data.bookingVersion}</p>
        {preview.data.latestQuoteId!==quote.id?<Button variant="outline" disabled={busy} onClick={()=>select(preview.data.latestQuoteId)}>View latest quote</Button>:
          preview.data.eligible?<><p>Current slot: {new Date(preview.data.startsAt).toLocaleString()} – {new Date(preview.data.endsAt).toLocaleString()} · {quoteMoney(preview.data.priceCents??-1,preview.data.currency)} before tax.</p>
            {!reissueReview&&<Button disabled={busy||preview.isFetching} onClick={()=>setReissueReview(preview.data)}>Review replacement draft</Button>}</>:
          bookingStale?<p>Booking changed or is unavailable. Reconcile before continuing.</p>:null}
      </>}
      {reissueReview&&<div role="group" aria-label="Confirm replacement draft" className="space-y-2 rounded border p-3">
        <p className="text-sm">Create a new draft for this booking version, retaining the previous notes and tax rate but no expiry? The previous quote stays in history. Fresh customer approval is required before creating a job.</p>
        {!reissueCurrent&&!preview.isFetching&&<p role="alert">The booking preview changed. Cancel and review it again.</p>}
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy||!reissueCurrent} onClick={()=>{
            if(busy||!reissueCurrent)return;
            perform({kind:"reissue",id:quote.id,version:reissueReview.bookingVersion});
            setReissueReview(null);
          }}>Confirm replacement draft</Button>
          <Button variant="outline" disabled={busy} onClick={()=>setReissueReview(null)}>Cancel</Button>
        </div>
      </div>}
      <Button variant="outline" disabled={busy||preview.isFetching} onClick={()=>void preview.refetch()}>Refresh booking status</Button>
    </div>}
    {confirm ? <div className="space-y-3 rounded border p-3"><p className="text-sm">{confirm==="sent"?"Confirm you have shared this quote with the customer outside Titan Zero.":confirm==="approved"?"Confirm the customer has actually approved this quote.":confirm==="declined"?"Confirm the customer declined this quote.":"Confirm this quote has expired."}</p><div className="flex gap-2">{confirmationStale&&<p role="alert">Customer or property changed since review. Cancel and confirm again.</p>}<Button disabled={confirmationStale||!canConfirmQuoteStatus(quote,confirm,busy,stale)} onClick={()=>{if(confirmationStale||!canConfirmQuoteStatus(quote,confirm,busy,stale))return;perform({kind:"status",id:quote.id,status:confirm});setConfirm(null);}}>Confirm</Button><Button variant="outline" disabled={busy} onClick={()=>setConfirm(null)}>Cancel</Button></div></div>:<div className="flex flex-wrap gap-2">{quoteActions(quote).map(status=><Button variant="outline" key={status} disabled={!canConfirmQuoteStatus(quote,status,busy,stale)} onClick={()=>{if(canConfirmQuoteStatus(quote,status,busy,stale)){setConfirmContext(contextKey);setConfirm(status);}}}>{actionLabels[status]}</Button>)}</div>}
    {quote.status==="approved"&&(quote.workOrderId?<div className="flex flex-wrap items-center gap-2"><p className="text-sm">Linked work order</p><BusinessRecordLink kind="job" id={quote.workOrderId} companyId={quote.companyId} disabled={busy}/>{!busy&&invoiceQuoteHref(quote.id,quote.companyId)&&<a className="text-sm underline" href={invoiceQuoteHref(quote.id,quote.companyId)!}>Review invoicing</a>}</div>:<form className="space-y-3 border-t pt-4" onSubmit={e=>{e.preventDefault();setError(null);try{if(canCreateLinkedJob(quote,busy,stale))perform({kind:"job",id:quote.id,title:jobTitle(title)});}catch(err){setError(err instanceof Error?err:new Error("Invalid title"));}}}><Label className="grid gap-2">Job title<Input required maxLength={200} value={title} onChange={e=>setTitle(e.target.value)}/></Label><ErrorNotice error={error}/><Button type="submit" disabled={!canCreateLinkedJob(quote,busy,stale)}>Create linked job</Button></form>)}
  </Card>;
}
function Workspace({companyId,actorId}:Scope) {
  const client=useQueryClient();
  const key=["business-quotes",companyId,actorId] as const;
  const scope={companyId,actorId};
  const [selected,setSelected]=useState<string|null>(()=>linkedRecord(window.location.search,companyId));
  const [bookingFilter,setBookingFilter]=useState(()=>linkedBookingQuote(window.location.search,companyId));
  const [reference,setReference]=useState(""),[referenceError,setReferenceError]=useState<Error|null>(null);
  const [recovery,setRecovery]=useState(()=>loadQuoteRetry(scope));
  const pending=recovery.pending;
  const [notice,setNotice]=useState<string|null>(null),[discarding,setDiscarding]=useState(false);
  const working=useRef(false);
  useEffect(()=>{
    const sync=()=>setRecovery(loadQuoteRetry({companyId,actorId}));
    window.addEventListener("storage",sync);window.addEventListener("focus",sync);
    const timer=window.setInterval(sync,1000);
    return()=>{window.removeEventListener("storage",sync);window.removeEventListener("focus",sync);window.clearInterval(timer);};
  },[companyId,actorId]);
  const [formVersion,setFormVersion]=useState(0);
  const [filter,setFilter]=useState<"all"|QuoteStatus>("all");
  const list=useQuery({...canonicalLookup,queryKey:key,queryFn:async()=>scopedRows((await read<{data:Quote[]}>(quotesPath,scope)).data,companyId),retry:false});
  const mutation=useMutation({
    mutationFn:async(op:Operation)=>{
      authorize(scope);
      if(op.kind==="create"){
        if(!navigator.locks)throw Error("Secure quote coordination is unavailable.");
        return navigator.locks.request(quoteRetryKey(companyId),{mode:"exclusive",ifAvailable:true},async lock=>{
          if(!lock)throw Error("Another tab is reconciling a quote. Refresh before retrying.");
          authorize(scope);
          return executeQuoteAttempt(companyId,actorId,op.request,op.retry,localStorage,async request=>{
            const body=await(await apiRequest("POST","lines" in request?multilineQuotesPath:quotesPath,request,{expectedCompanyId:companyId,expectedActorId:actorId})).json();
            authorize(scope);
            return body.data;
          });
        });
      }
      if(op.kind==="reissue"){
        const body=await(await apiRequest("POST",quotePath(op.id,"reissue"),{expectedVersion:op.version,confirmed:true},{expectedCompanyId:companyId,expectedActorId:actorId})).json() as {data:{created:boolean;quote:Quote}};
        authorize(scope);
        const q=scopedRows([body.data.quote],companyId)[0];
        if(typeof body.data.created!=="boolean"||q.supersedesQuoteId!==op.id||q.bookingVersion!==op.version)throw Error("Replacement quote receipt unavailable. Refresh booking status.");
        return {id:q.id,warning:null};
      }
      if(op.kind==="status"){
        const body=await(await apiRequest("PATCH",quotePath(op.id,"status"),{status:op.status},{expectedCompanyId:companyId,expectedActorId:actorId})).json() as {data:Quote};
        const q=scopedRows([body.data],companyId)[0];if(q.id!==op.id)throw new Error("Quote changed unexpectedly.");
      }else{
        const response=await(await apiRequest("POST",quotePath(op.id,"job"),{title:op.title},{expectedCompanyId:companyId,expectedActorId:actorId})).json() as {data:unknown};
        authorize(scope);
        const current=await read<{data:Quote}>(quoteDetailPath(op.id),scope).then(result=>result.data).catch(()=>{throw Error("Job may have been created but its receipt could not be verified. Refresh the quote before retrying.");});
        const receipt=checkedQuoteJobReceipt(response.data,current,{id:op.id,companyId});
        return {id:op.id,warning:receipt.created?"Linked job created and verified.":"Existing linked job verified; no duplicate created."};
      }
      authorize(scope);
      return {id:op.id,warning:null};
    },
    onSuccess:async(result,op)=>{setRecovery(loadQuoteRetry(scope));if(op.kind==="create"){setFormVersion(v=>v+1);setFilter("all");}setNotice(result.warning);setSelected(result.id);await Promise.all([client.invalidateQueries({queryKey:["business-quotes",companyId]}),client.invalidateQueries({queryKey:["booking-quote-reissue",companyId,actorId]})]);},
    onError:()=>{setRecovery(loadQuoteRetry(scope));void Promise.all([client.invalidateQueries({queryKey:["business-quotes",companyId]}),client.invalidateQueries({queryKey:["booking-quote-reissue",companyId,actorId]})]);},
    onSettled:()=>{working.current=false;},
    retry:false
  });
  const detail=useQuery({...canonicalLookup,queryKey:["business-quotes",companyId,actorId,"detail",selected],enabled:!!selected,retry:false,
    queryFn:async()=>{const q=scopedRows([(await read<{data:Quote}>(quoteDetailPath(selected!),scope)).data],companyId)[0];if(q.id!==selected)throw Error("Quote reference changed.");return q;}});
  const current=detail.isSuccess&&!detail.isFetching?detail.data:undefined;
  const rows=list.isSuccess?quotesForBooking(list.data,companyId,bookingFilter).filter(q=>filter==="all"||q.status===filter):[];
  const perform=(op:Operation)=>{
    if(working.current||discarding||recovery.error)return;
    working.current=true;setNotice(null);mutation.mutate(op);
  };
  const discard=async()=>{
    if(working.current||discarding||!pending||recovery.error)return;
    working.current=true;setDiscarding(true);setNotice(null);
    try{
      authorize(scope);
      if(!navigator.locks)throw Error("Secure quote coordination is unavailable.");
      await navigator.locks.request(quoteRetryKey(companyId),{mode:"exclusive",ifAvailable:true},async lock=>{
        if(!lock)throw Error("Another tab is reconciling this quote.");
        authorize(scope);
        const refreshed=await list.refetch();
        if(!refreshed.isSuccess)throw Error("Refresh failed. Keep the pending request.");
        authorize(scope);
        if(!window.confirm("Review the refreshed quote list before discarding. The list is limited to 100 records and cannot prove that no quote was created. If uncertain, keep and retry the exact request. Discard only if you have independently reconciled the attempt."))return;
        authorize(scope);
        clearQuoteRetry(companyId,actorId,pending,localStorage);
        mutation.reset();setFormVersion(v=>v+1);
      });
    }catch(e){setNotice(e instanceof Error?e.message:"Quote reconciliation failed.");}
    finally{working.current=false;setDiscarding(false);setRecovery(loadQuoteRetry(scope));}
  };
  try{authorize(scope);}catch(e){return <ErrorNotice error={e}/>;}
  const busy=mutation.isPending||discarding||!!recovery.error;
  return <div className="space-y-5">
    <header><h1 className="text-2xl font-semibold">Quotes</h1><p className="text-muted-foreground">Create catalogue-backed quotes, record customer decisions and convert approved quotes into jobs.</p></header>
    <ErrorNotice error={mutation.error}/><ErrorNotice error={recovery.error?new Error(recovery.error):null}/>{notice&&<p role="status">{notice}</p>}
    <p className="text-xs text-muted-foreground">Pending quote inputs (including notes) are saved locally until reconciliation. Use a trusted device; this is not cross-device recovery.</p>
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <Card className="space-y-4 p-4 md:p-6"><h2 className="text-lg font-semibold">New quote</h2><QuoteForm key={formVersion} companyId={companyId} actorId={actorId} pending={pending} busy={busy} submit={request=>perform({kind:"create",request,retry:false})} retry={()=>{if(pending)perform({kind:"create",request:pending,retry:true});}} discard={()=>void discard()}/></Card>
      <div className="space-y-5">
        <Card className="space-y-4 p-4 md:p-6"><h2 className="text-lg font-semibold">Saved quotes</h2>
          {bookingFilter&&<div className="space-y-2 rounded-md border p-3 text-sm"><p>Showing quotes linked to booking <span className="break-all font-medium">{bookingFilter}</span> in the current records. Replacement versions are included. Creating an ordinary quote here does not automatically link it to this booking.</p><Button type="button" variant="outline" disabled={busy||pending!==null} onClick={()=>{setBookingFilter(null);setSelected(null);}}>Show all quotes</Button></div>}
          <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();setReferenceError(null);try{quoteDetailPath(reference.trim());setSelected(reference.trim().toLowerCase());}catch(err){setReferenceError(err instanceof Error?err:new Error("Invalid reference"));}}}><Label className="grid flex-1 gap-2">Exact quote reference<Input value={reference} onChange={e=>setReference(e.target.value)} maxLength={36}/></Label><Button type="submit" disabled={busy} className="self-end">Find quote</Button></form><ErrorNotice error={referenceError}/>
          <Label className="grid gap-2">Status<select className={selectStyle} value={filter} onChange={e=>setFilter(e.target.value as typeof filter)}>{["all","draft","sent","approved","declined","expired"].map(s=><option key={s} value={s}>{s}</option>)}</select></Label>
          {list.isLoading&&<p role="status">Loading quotes…</p>}<ErrorNotice error={list.error}/>{list.isError&&<Button variant="outline" onClick={()=>void list.refetch()}>Try again</Button>}
          {list.isSuccess&&rows.length===0&&<p className="text-sm text-muted-foreground">{bookingFilter?"No matching linked quotes in the current records. This does not prove that a quote has never been created.":"No matching quotes."}</p>}
          {rows.map(q=><button type="button" disabled={mutation.isPending} className="block w-full rounded border p-3 text-left hover:bg-muted" aria-pressed={selected===q.id} key={q.id} onClick={()=>setSelected(q.id)}><span className="block font-medium">{q.serviceName??(q.multilineSnapshot?"Multi-service quote":"Existing quote")} · {q.status}</span><span className="block text-sm">{quoteMoney(q.totalCents,q.currency)}</span><span className="block text-xs break-all text-muted-foreground">{q.id}</span></button>)}
          {list.isSuccess&&list.data.length===100&&<p className="text-xs text-muted-foreground">Showing the 100 most recently updated quotes.</p>}
        </Card>
        <ErrorNotice error={detail.error}/>{selected&&detail.isError&&<Button variant="outline" disabled={busy||pending!==null||detail.isFetching} onClick={()=>void detail.refetch()}>Try again</Button>}{detail.isFetching&&<p role="status">Checking quote…</p>}
        {current&&<QuoteDetails key={current.id+":"+current.status} quote={current} actorId={actorId} busy={busy||pending!==null} perform={perform} select={setSelected}/>}
      </div>
    </div>
  </div>;
}
export default function BusinessQuotesPage(){
  const companies=useQuery({queryKey:["/api/auth/companies"],queryFn:()=>read<CompanyList>("/api/auth/companies"),retry:false,refetchOnMount:"always"});
  if(companies.isPending)return <p role="status">Checking company…</p>;
  if(companies.isError)return <div className="space-y-3"><ErrorNotice error={companies.error}/><Button onClick={()=>void companies.refetch()}>Try again</Button></div>;
  const active=companies.data?.companies.find(c=>c.id===companies.data?.activeCompanyId);
  if(!active||!canRemoveCustomer(active.role))return <p role="alert">A company owner or administrator is required to manage quotes.</p>;
  let actorId:string;
  try{actorId=workspaceActorId(AuthStorage.getAuthHeader(),active.id);}catch(e){return <ErrorNotice error={e}/>;}
  return <Workspace key={active.id+":"+actorId} companyId={active.id} actorId={actorId}/>;
}
