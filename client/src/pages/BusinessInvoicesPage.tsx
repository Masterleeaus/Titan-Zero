import { useEffect, useRef, useState, type FormEvent } from "react";
import { linkedRecord, linkedInvoiceQuote } from "@/lib/business-record-links";
import { BusinessRecordLink } from "@/components/business/BusinessRecordLink";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiRequest } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization, workspaceActorId } from "@/lib/workspace-company-request";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { canRemoveCustomer, scopedRows, customerPath, type CustomerDetail } from "@/lib/customer-directory";
import { quotesPath, quoteDetailPath, quoteMoney, type Quote } from "@/lib/business-quote-form";
import { jobsPath, jobDetailPath, verifiedJobDetail, type Job } from "@/lib/business-job-form";
import { invoiceListPath, invoicePageSize, invoiceDetailPath, verifiedInvoice, invoiceExport, invoicePath, quoteInvoicePath, invoiceCandidates, linkedExistingInvoice, checkedLinkedQuoteForReview, exactLinkedInvoiceReview, verifyInvoiceCreation, invoiceBalance, invoiceActions, duePayload, canRecordPayment, paymentMethods, paymentPayload, paymentStorageKey, readPaymentJournal, executePaymentAttempt, definitivePaymentRefusal, requireFreshPaymentInvoice, paymentReceipt, verifiedInvoiceReceipts, verifiedInvoicePaymentInstructions, verifiedServicePaymentMethods, paymentMethodSettingsPath, paymentMethodPath, directPaymentMethods, type DirectPaymentMethod, type Invoice, type InvoiceAction, type Payment, type PaymentMethod, receiptReversalPath, canReverseReceipt, receiptReversalPayload, verifiedReceiptReversal, type InvoiceReceipt } from "@/lib/business-invoice-form";

import { blocksNewInvoiceReceipt, INVOICE_RECEIPT_VERIFICATION_LIMIT } from "@/lib/invoice-receipt-entry-policy";
import { shareLinkPath, verifiedShareLinkStatus, verifiedShareLinkCreation } from "@/lib/public-invoice-view";
import { qrSvg } from "@/lib/qr-code";

type CompanyList = { activeCompanyId: string | null; companies: Array<{ id: string; role: string | null }> };
type PaymentRetry = { payment: Payment | null; error: string | null };
const labels: Record<InvoiceAction,string> = { issue:"Record issue",mark_overdue:"Mark overdue",void:"Void invoice" };
type InvoiceScope={companyId:string;actorId:string};
function verifyScope(scope:InvoiceScope){checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),scope.companyId,scope.actorId);}
async function read<T>(path:string,scope?:InvoiceScope):Promise<T>{
  if(scope)verifyScope(scope);
  const data=await (await apiRequest("GET",path,undefined,scope?{expectedCompanyId:scope.companyId,expectedActorId:scope.actorId}:undefined)).json() as T;
  if(scope)verifyScope(scope);
  return data;
}
const message = (e:unknown) => e instanceof Error ? e.message : typeof e === "string" ? e : "Request failed.";
const localTime = (s:string|null) => s ? new Date(s).toLocaleString() : "—";
function ErrorNotice({error}:{error:unknown}){return error?<p role="alert" className="rounded border border-destructive p-3 text-sm text-destructive">{message(error)}</p>:null;}
function loadRetry(i:Invoice,actorId:string):PaymentRetry {
  try {
    if(!navigator.locks)throw new Error("This browser cannot safely coordinate payment retries. Use a supported secure browser.");
    checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),i.companyId,actorId);
    return {payment:readPaymentJournal(i,actorId,localStorage,sessionStorage),error:null};
  } catch(e){return {payment:null,error:message(e)};}
}
type CareEvidence = {
  contract: "customer-care-assessment.v1"; companyId: string; clientId: string; jobId: string; assessedAt: string;
  completion: "verified" | "not_completed" | "unverified";
  completionSummary: { body: string } | null;
  review: { completionEligibility: "eligible_for_review_assessment" | "not_eligible" | "unverified"; sendAuthorized: false };
  invoices: Array<{ invoiceId: string; evidence: "recorded" | "not_payable" | "unverified"; financialFacts: { currency: string; totalCents: number; recordedPaidCents: number; balanceCents: number; recordedReceiptCount: number } | null }>;
  sendAuthorized: false;
};
function CustomerCareEvidence({ invoice:i, actorId, busy }: { invoice:Invoice; actorId:string; busy:boolean }) {
  const [email,setEmail]=useState("");
  const [contactConfirmed,setContactConfirmed]=useState(false);
  const [holdConfirmed,setHoldConfirmed]=useState(false);
  const evidence=useQuery({
    queryKey:["customer-care-evidence",i.companyId,actorId,i.clientId,i.workOrderId,i.id,i.status,i.paidCents],
    enabled:false,retry:false,gcTime:0,
    queryFn:async()=>{
      verifyScope({companyId:i.companyId,actorId});
      if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(i.workOrderId))throw new Error("Invalid job reference.");
      const url=customerPath(i.clientId)+"/jobs/"+encodeURIComponent(i.workOrderId)+"/care-assessment";
      const response=await apiRequest("GET",url,undefined,{expectedCompanyId:i.companyId,expectedActorId:actorId});
      const {data}=await response.json() as {data:CareEvidence};
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),i.companyId,actorId);
      if(!data||data.contract!=="customer-care-assessment.v1"||data.companyId!==i.companyId||
        data.clientId!==i.clientId||data.jobId!==i.workOrderId||data.sendAuthorized!==false||
        data.review?.sendAuthorized!==false||!Number.isFinite(Date.parse(data.assessedAt))||
        !["verified","not_completed","unverified"].includes(data.completion)||
        !["eligible_for_review_assessment","not_eligible","unverified"].includes(data.review.completionEligibility)||
        (data.completion==="verified")!==(data.review.completionEligibility==="eligible_for_review_assessment")||
        !Array.isArray(data.invoices)||data.invoices.length>100)
        throw new Error("Customer evidence changed. Refresh the workspace.");
      const matches=data.invoices.filter(x=>x.invoiceId===i.id);
      if(matches.length!==1||!["recorded","not_payable","unverified"].includes(matches[0].evidence))
        throw new Error("Invoice evidence unavailable. Refresh the workspace.");
      const entry=matches[0],f=entry.financialFacts;
      if(entry.evidence==="recorded"){
        if(!f||f.currency!==i.currency||![f.totalCents,f.recordedPaidCents,f.balanceCents,f.recordedReceiptCount].every(v=>Number.isSafeInteger(v)&&v>=0)||
          f.totalCents!==i.totalCents||f.recordedPaidCents!==i.paidCents||f.balanceCents!==f.totalCents-f.recordedPaidCents)
          throw new Error("Invoice balance changed. Refresh the workspace.");
      }else if(f!==null)throw new Error("Unverified financial evidence.");
      if(data.completion==="verified"?(typeof data.completionSummary?.body!=="string"||data.completionSummary.body.length>1000):data.completionSummary!==null)
        throw new Error("Completion evidence unavailable.");
      return {data,entry};
    },
  });
  const proposal=useMutation({
    retry:false,
    mutationFn:async()=>{
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),i.companyId,actorId);
      if(!contactConfirmed||!holdConfirmed||!email.trim()||!evidence.isSuccess||evidence.isFetching||
        evidence.data.data.review.completionEligibility!=="eligible_for_review_assessment")throw new Error("Refresh evidence and confirm the customer contact.");
      if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(i.workOrderId))throw new Error("Invalid job reference.");
      const response=await apiRequest("POST",customerPath(i.clientId)+"/jobs/"+encodeURIComponent(i.workOrderId)+"/review-invitation",
        {email:email.trim(),confirmedContact:true,confirmedNoContactHold:true},
        {expectedCompanyId:i.companyId,expectedActorId:actorId});
      const {data}=await response.json() as {data:{companyId:string;clientId:string;jobId:string;approvalId:string;approvalStatus:string;replayed:boolean;sendAuthorized:false}};
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),i.companyId,actorId);
      if(!data||data.companyId!==i.companyId||data.clientId!==i.clientId||data.jobId!==i.workOrderId||
        typeof data.approvalId!=="string"||!data.approvalId||!["pending","approved","rejected","expired","revoked"].includes(data.approvalStatus)||
        typeof data.replayed!=="boolean"||data.sendAuthorized!==false)throw new Error("Approval response changed.");
      return data;
    },
  });
  const result=evidence.isSuccess&&!evidence.isFetching&&!busy?evidence.data:null;
  return <section className="space-y-2 rounded border p-3" aria-label="Customer care evidence">
    <h3 className="font-semibold">Customer care evidence</h3>
    <p className="text-sm text-muted-foreground">Check recorded completion and payment receipts before responding to a customer.</p>
    <Button type="button" variant="outline" disabled={busy||evidence.isFetching||proposal.isPending} onClick={()=>{setContactConfirmed(false);setHoldConfirmed(false);proposal.reset();void evidence.refetch();}}>{evidence.isFetching?"Checking…":"Check customer evidence"}</Button>
    <ErrorNotice error={evidence.error}/>
    {result&&<>
      <p className="text-xs text-muted-foreground">Assessed {localTime(result.data.assessedAt)}. Refresh before using this evidence.</p>
      <p className="text-sm">{result.data.completionSummary?.body??(result.data.completion==="unverified"?"Completion requires evidence reconciliation.":"Parent job is not completed.")}</p>
      {result.entry.financialFacts?<p className="text-sm">Recorded receipts: {result.entry.financialFacts.recordedReceiptCount} · Recorded paid: {quoteMoney(result.entry.financialFacts.recordedPaidCents,i.currency)} · Balance: {quoteMoney(result.entry.financialFacts.balanceCents,i.currency)}</p>:<p className="text-sm">{result.entry.evidence==="not_payable"?"Invoice is not payable.":"Payment evidence requires reconciliation; do not quote a balance."}</p>}
      <p className="text-sm">{result.data.review.completionEligibility==="eligible_for_review_assessment"?"Completion meets the objective review-assessment prerequisite.":"Completion does not establish review eligibility."}</p>
      {result.data.review.completionEligibility==="eligible_for_review_assessment"&&<div className="space-y-2 border-t pt-3">
        <p className="text-sm font-medium">Review invitation proposal</p>
        <p className="text-xs text-muted-foreground">Confirm the current customer email and any documented contact restrictions. The system checks consent and suppression again and records a single proposal in Approvals. This does not send a message.</p>
        <Label className="grid gap-2">Verified customer email<Input type="email" value={email} onChange={e=>{setEmail(e.target.value);setContactConfirmed(false);setHoldConfirmed(false);proposal.reset();}} disabled={proposal.isPending}/></Label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={contactConfirmed} disabled={proposal.isPending} onChange={e=>setContactConfirmed(e.target.checked)}/>I have verified this address belongs to this customer.</label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={holdConfirmed} disabled={proposal.isPending} onChange={e=>setHoldConfirmed(e.target.checked)}/>I have checked there is no documented contact restriction or active human takeover preventing outreach.</label>
        <Button type="button" variant="outline" disabled={busy||proposal.isPending||!contactConfirmed||!holdConfirmed||!email.trim()} onClick={()=>proposal.mutate()}> {proposal.isPending?"Recording…":"Request review approval"}</Button>
        <ErrorNotice error={proposal.error}/>
        {proposal.isSuccess&&<p role="status" className="text-sm break-all">{proposal.data.replayed?"Existing proposal recovered":"Proposal recorded"} · {proposal.data.approvalStatus} · Approval {proposal.data.approvalId}. Not sent.</p>}
      </div>}
      <p className="text-xs text-muted-foreground">Internal evidence and approval proposals only. No customer message has been sent.</p>
    </>}
  </section>;
}
function CustomerShareLink({invoice:i,actorId,busy}:{invoice:Invoice;actorId:string;busy:boolean}){
  const scope={companyId:i.companyId,actorId};
  const [created,setCreated]=useState<{url:string;expiresAt:string;qr:string|null}|null>(null);
  const [copied,setCopied]=useState(false);
  const [confirmReplace,setConfirmReplace]=useState(false);
  const status=useQuery({queryKey:["business-invoice-share",i.companyId,actorId,i.id],queryFn:async()=>
    verifiedShareLinkStatus((await read<{data:unknown}>(shareLinkPath(i.id,"status"),scope)).data,i.id),
    retry:false,staleTime:0,refetchOnMount:"always",enabled:i.status!=="draft"});
  const change=useMutation({
    retry:false,
    mutationFn:async(action:"create"|"revoke")=>{
      verifyScope(scope);
      const response=await(await apiRequest("POST",shareLinkPath(i.id,action),{},{expectedCompanyId:i.companyId,expectedActorId:actorId})).json() as {data:unknown};
      verifyScope(scope);
      if(action==="revoke")return null;
      const link=verifiedShareLinkCreation(response.data,i.id,i.companyId);
      const url=window.location.origin+link.path;
      // Made in this browser: the link is never sent to an outside QR service.
      let qr:string|null=null;try{qr="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(qrSvg(url));}catch{qr=null;}
      return {url,expiresAt:link.expiresAt,qr};
    },
    onMutate:()=>{setCreated(null);setCopied(false);setConfirmReplace(false);},
    onSuccess:result=>setCreated(result),
    onSettled:()=>{void status.refetch();},
  });
  const copy=async()=>{if(!created)return;try{await navigator.clipboard.writeText(created.url);setCopied(true);}catch{setCopied(false);}};
  const link=status.isSuccess&&!status.isFetching?status.data.link:undefined;
  const locked=busy||change.isPending||status.isFetching;
  return <section className="space-y-2 rounded border p-3" aria-label="Customer link">
    <h3 className="font-semibold">Customer link</h3>
    {i.status==="draft"?<p className="text-sm text-muted-foreground">Issue the invoice to make a link the customer can open.</p>:<>
      <p className="text-sm text-muted-foreground">A private page showing the amount due and how to pay you. It doesn't send anything; you share the link yourself. Anyone with the link can see the invoice, so only send it to the customer.</p>
      <ErrorNotice error={status.error}/><ErrorNotice error={change.error}/>
      {link===null&&!created&&<p className="text-sm">No customer link yet.</p>}
      {link&&!created&&<p className="text-sm">{link.expired?"The last link has expired.":"A link is active until "+localTime(link.expiresAt)+"."} The full link isn't kept for safety, so make a new link if you need to send it again.</p>}
      {created&&<div className="space-y-2 rounded bg-muted p-2"><p className="text-sm font-medium">New link, active for 30 days until {localTime(created.expiresAt)}. Copy it or save the QR code now: neither will be shown again.</p>
        <Input readOnly value={created.url} onFocus={e=>e.currentTarget.select()} aria-label="Customer invoice link"/>
        <Button type="button" variant="outline" onClick={()=>void copy()}>{copied?"Copied":"Copy link"}</Button>
        {created.qr&&<div className="space-y-2"><img src={created.qr} alt="QR code for the customer invoice link" className="h-40 w-40 rounded bg-white p-1"/>
          <p className="text-xs text-muted-foreground">The customer can scan this to open the same link. It stops working when the link expires, is replaced or is turned off.</p>
          <Button type="button" variant="outline" asChild><a href={created.qr} download={"invoice-"+i.id.slice(0,8)+"-qr.svg"}>Download QR code</a></Button></div>}
        </div>}
      {confirmReplace?<div className="space-y-2"><p className="text-sm">The current link will stop working. Make a new one?</p><div className="flex gap-2"><Button type="button" disabled={locked} onClick={()=>change.mutate("create")}>Make new link</Button><Button type="button" variant="outline" disabled={locked} onClick={()=>setConfirmReplace(false)}>Back</Button></div></div>
      :<div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={locked||!status.isSuccess} onClick={()=>link&&!link.expired?setConfirmReplace(true):change.mutate("create")}>{link&&!link.expired?"Make a new link":"Make customer link"}</Button>
        {link&&<Button type="button" variant="outline" disabled={locked} onClick={()=>change.mutate("revoke")}>Turn off link</Button>}
      </div>}
    </>}
  </section>;
}
// Owner-only. Cancels one whole receipt that was recorded in error; the receipt stays in the history.
function ReceiptReversal({invoice:i,receipt:r,actorId,busy,refresh}:{invoice:Invoice;receipt:InvoiceReceipt;actorId:string;busy:boolean;refresh:()=>Promise<unknown>}){
  const [open,setOpen]=useState(false);
  const [reason,setReason]=useState("");
  const [confirmed,setConfirmed]=useState(false);
  // One key per attempt, kept across retries so a lost reply can't reverse twice.
  const [key,setKey]=useState(()=>crypto.randomUUID());
  const reverse=useMutation({retry:false,mutationFn:async()=>{
    const scope={companyId:i.companyId,actorId};
    verifyScope(scope);
    const body=receiptReversalPayload(reason,key,confirmed);
    const response=await(await apiRequest("POST",receiptReversalPath(i.id,r.id),body,{expectedCompanyId:i.companyId,expectedActorId:actorId})).json() as {data:unknown};
    verifyScope(scope);
    return verifiedReceiptReversal(response.data,i,r);
  },onSuccess:()=>{setOpen(false);setReason("");setConfirmed(false);setKey(crypto.randomUUID());void refresh();}});
  if(!open)return <Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>setOpen(true)}>Reverse this receipt</Button>;
  return <div className="space-y-2 rounded bg-muted p-2">
    <p className="text-sm">Use this when the receipt was recorded by mistake or the payment bounced. The receipt stays in the history and the invoice balance goes back up by {quoteMoney(r.amountCents,r.currency)}. No money is refunded or moved.</p>
    <Label htmlFor={"reverse-reason-"+r.id}>Reason</Label>
    <Textarea id={"reverse-reason-"+r.id} maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)} disabled={reverse.isPending}/>
    <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={reverse.isPending}/> This receipt should no longer count as paid.</label>
    <ErrorNotice error={reverse.error}/>
    <div className="flex gap-2"><Button type="button" disabled={busy||reverse.isPending||!confirmed||!reason.trim()} onClick={()=>reverse.mutate()}>{reverse.isPending?"Reversing…":"Reverse receipt"}</Button>
      <Button type="button" variant="outline" disabled={reverse.isPending} onClick={()=>{setOpen(false);reverse.reset();}}>Cancel</Button></div>
  </div>;
}
function InvoiceEditor({invoice:i,refresh,busy,actorId,isOwner=false}:{invoice:Invoice;refresh:()=>Promise<unknown>;busy:boolean;actorId:string;isOwner?:boolean}){
  const [amount,setAmount]=useState("");
  const [method,setMethod]=useState<PaymentMethod>("cash");
  const localDateInput=()=>{const date=new Date();return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,10);};
  const [receivedOn,setReceivedOn]=useState(localDateInput);
  const [reference,setReference]=useState("");
  const [evidenceNote,setEvidenceNote]=useState("");
  const [confirmedReceived,setConfirmedReceived]=useState(false);
  const [confirm,setConfirm]=useState<InvoiceAction|null>(null);
  const [retry,setRetry]=useState<PaymentRetry>(()=>loadRetry(i,actorId));
  const [error,setError]=useState<string|null>(null);
  const [receipt,setReceipt]=useState<string|null>(null);
  const [receiptWarning,setReceiptWarning]=useState<string|null>(null);
  useEffect(()=>{
    const sync=()=>{
      const next=loadRetry(i,actorId);setRetry(next);
      try{checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),i.companyId,actorId);}catch{
        setReceipt(null);setReceiptWarning(null);setAmount("");setReference("");setEvidenceNote("");setConfirmedReceived(false);
      }
    };
    const onStorage=()=>sync();
    window.addEventListener("storage",onStorage);window.addEventListener("focus",sync);
    sync();
    return()=>{window.removeEventListener("storage",onStorage);window.removeEventListener("focus",sync);};
  },[i,actorId]);
  const payment=useMutation({
    mutationFn:async(op:{expected:Payment|null;amount:string;method:PaymentMethod;receivedOn:string;reference:string;evidenceNote:string;confirmedReceived:boolean})=>{
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),i.companyId,actorId);
      if(!navigator.locks)throw new Error("Secure payment coordination is unavailable in this browser.");
      return navigator.locks.request(paymentStorageKey(i.companyId,i.id),{mode:"exclusive",ifAvailable:true},async lock=>{
        if(!lock)throw new Error("This invoice is being reconciled in another tab. Refresh before retrying.");
        return executePaymentAttempt(i,actorId,op.expected,localStorage,sessionStorage,async()=>{
          const fresh=await read<{data:Invoice}>(invoiceDetailPath(i.id),{companyId:i.companyId,actorId});
          return paymentPayload(requireFreshPaymentInvoice(i,fresh.data),op.amount,op.method,crypto.randomUUID(),{
            receivedOn:op.receivedOn,reference:op.reference,evidenceNote:op.evidenceNote,confirmedReceived:op.confirmedReceived,
          });
        },async p=>{
          try {
            verifyScope({companyId:i.companyId,actorId});
            const response=await(await apiRequest("POST",invoicePath(i.id,"payments"),p,{expectedCompanyId:i.companyId,expectedActorId:actorId})).json() as {data:unknown};
            verifyScope({companyId:i.companyId,actorId});
            return paymentReceipt(response.data,i,p);
          } catch(e) {
            if (!(e instanceof ApiError)) throw e;
            const refusal=definitivePaymentRefusal(e.status,e.data);
            if(!refusal)throw e;
            // Same company/actor and exact submitted journal under the browser lock.
            checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),i.companyId,actorId);
            return refusal;
          }
        });
      });
    },
    onSuccess:async(result)=>{
      const retryState=loadRetry(i,actorId);setRetry(retryState);setAmount("");setReference("");setEvidenceNote("");setConfirmedReceived(false);
      setReceivedOn(localDateInput());
      try{checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),i.companyId,actorId);setReceipt(result.receiptId);setReceiptWarning(result.warning);}catch{setReceipt(null);setReceiptWarning(null);}
      await refresh();
    },
    onError:async()=>{setRetry(loadRetry(i,actorId));await refresh();},
    retry:false,
  });
  const status=useMutation({
    mutationFn:async(action:InvoiceAction)=>{
      verifyScope({companyId:i.companyId,actorId});
      const response=await(await apiRequest("PATCH",invoicePath(i.id,"status"),{action},{expectedCompanyId:i.companyId,expectedActorId:actorId})).json() as {data:Invoice};
      verifyScope({companyId:i.companyId,actorId});
      const row=scopedRows([response.data],i.companyId)[0];
      if(row.id!==i.id)throw new Error("Invoice response changed.");
      invoiceBalance(row);
    },
    onSettled:async()=>{setConfirm(null);await refresh();},
    retry:false,
  });
  const locked=busy||payment.isPending||status.isPending;
  const record=(e:FormEvent)=>{
    e.preventDefault();if(locked)return;setError(null);setReceipt(null);setReceiptWarning(null);
    try{
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),i.companyId,actorId);
      if(retry.error)throw new Error(retry.error);
      if(newReceiptBlocked)throw new Error("Contact the business owner to reconcile the receipt history before entering another payment.");
      // Never silently turn an explicit retry into a new payment, or a new
      // payment into a retry discovered in a different tab.
      payment.mutate({expected:retry.payment,amount,method,receivedOn,reference:reference.trim(),evidenceNote:evidenceNote.trim(),confirmedReceived});
    }catch(e){setError(message(e));}
  };
  const customer=useQuery({queryKey:["invoice-customer",i.companyId,actorId,i.clientId],queryFn:async()=>{
    const row=scopedRows([(await read<{data:CustomerDetail}>(customerPath(i.clientId),{companyId:i.companyId,actorId})).data],i.companyId)[0];
    if(row.id!==i.clientId)throw new Error("Invoice customer changed.");
    return row;
  },retry:false,staleTime:0,refetchOnMount:"always"});
  const receipts=useQuery({queryKey:["business-invoice-receipts",i.companyId,actorId,i.id,i.paidCents,i.status],queryFn:async()=>
    verifiedInvoiceReceipts((await read<{data:unknown}>(invoicePath(i.id,"payments"),{companyId:i.companyId,actorId})).data,i),
    retry:false,staleTime:0,refetchOnMount:"always"});
  const instructions=useQuery({queryKey:["invoice-payment-instructions",i.companyId,actorId,i.id,i.status,i.issuedAt],queryFn:async()=>
    verifiedInvoicePaymentInstructions((await read<{data:unknown}>(invoicePath(i.id,"payment-instructions"),{companyId:i.companyId,actorId})).data,i),
    retry:false,staleTime:0,refetchOnMount:"always"});
  const newReceiptBlocked=blocksNewInvoiceReceipt(retry.payment!==null,receipts.data?.evidence,receipts.data?.receipts?.length);
  const receiptData=receipts.isSuccess&&receipts.isFetchedAfterMount&&!receipts.isFetching?receipts.data:null;
  const instructionData=instructions.isSuccess&&instructions.isFetchedAfterMount&&!instructions.isFetching?instructions.data:null;
  const exportCopy=()=>{
    setError(null);
    try{
      verifyScope({companyId:i.companyId,actorId});
      if(!customer.isSuccess||!customer.isFetchedAfterMount||customer.isFetching||!instructionData||locked)throw new Error("Refresh invoice, customer and payment instructions first.");
      const copy=invoiceExport(i,customer.data,new Date(),receiptData?.evidence==="recorded"?receiptData.receipts:null,instructionData.methods);
      const url=URL.createObjectURL(new Blob([copy],{type:"text/plain;charset=utf-8"}));
      const link=document.createElement("a");link.href=url;link.download="service-invoice-"+i.id+".txt";
      try{document.body.appendChild(link);link.click();}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
    }catch(e){setError(message(e));}
  };
  const actions=invoiceActions(i);
  return <Card className="space-y-4 p-4 md:p-6">
    <h2 className="text-lg font-semibold">Invoice details</h2>
    <p className="break-all text-xs text-muted-foreground">Reference {i.id}</p>
    <p className="text-sm">Customer: {customer.data?.name??"Checking customer…"}</p><ErrorNotice error={customer.error}/>
    <div className="flex flex-wrap gap-2">{customer.isSuccess&&!customer.isFetching&&<BusinessRecordLink kind="customer" id={i.clientId} companyId={i.companyId} disabled={locked}/>}<BusinessRecordLink kind="quote" id={i.quoteId} companyId={i.companyId} disabled={locked}/><BusinessRecordLink kind="job" id={i.workOrderId} companyId={i.companyId} disabled={locked}/></div>
    <Button type="button" variant="outline" disabled={locked||!customer.isSuccess||customer.isFetching||!instructionData} onClick={exportCopy}>Export printable invoice</Button>
    <p className="capitalize">{i.status==="sent"?"Issued":i.status}</p>
    <dl className="grid grid-cols-2 gap-2 text-sm">
      <dt>Subtotal</dt><dd>{quoteMoney(i.subtotalCents,i.currency)}</dd><dt>Tax</dt><dd>{quoteMoney(i.taxCents,i.currency)}</dd>
      <dt>Total</dt><dd>{quoteMoney(i.totalCents,i.currency)}</dd><dt>Recorded payments</dt><dd>{quoteMoney(i.paidCents,i.currency)}</dd>
      <dt>Outstanding</dt><dd className="font-semibold">{i.status==="void"?"Not payable":quoteMoney(invoiceBalance(i),i.currency)}</dd>
      <dt>Due</dt><dd>{localTime(i.dueAt)}</dd><dt>Issued</dt><dd>{localTime(i.issuedAt)}</dd><dt>Settled</dt><dd>{localTime(i.paidAt)}</dd>
    </dl>
    <section className="space-y-2 rounded border p-3" aria-label="Recorded receipts">
      <h3 className="font-semibold">Recorded receipts</h3>
      {receipts.isPending&&<p role="status" className="text-sm">Loading recorded receipts…</p>}
      <ErrorNotice error={receipts.error}/>
      {receiptData&&(receiptData.evidence==="unverified"
        ?<p role="alert" className="text-sm">Complete receipt history could not be verified. Evidence may be missing or inconsistent, or the history may exceed the verification limit. Contact the business owner before relying on the balance or recording another payment.</p>
        :receiptData.receipts.length===0?<p className="text-sm text-muted-foreground">No payments recorded.</p>
        :<ul className="space-y-2 text-sm">{receiptData.receipts.map(r=><li key={r.id} className="break-all">
          <div>{r.receivedOn} · {r.method.replaceAll("_"," ")} · {quoteMoney(r.amountCents,r.currency)} · reference {r.reference} · {r.id}{r.id===receipt?" (just recorded)":""}</div>
          <div className="text-muted-foreground">Evidence checked: {r.evidenceNote} · recorded by {r.recordedBy}</div>
          {r.reversal&&<div className="font-medium">Reversed {localTime(r.reversal.reversedAt)} by {r.reversal.reversedBy}: {r.reversal.reason}. Not counted as paid.</div>}
          {isOwner&&canReverseReceipt(i,r)&&<ReceiptReversal invoice={i} receipt={r} actorId={actorId} busy={busy||locked} refresh={refresh}/>}
        </li>)}</ul>)}
      {receiptData?.evidence==="recorded"&&<p className="text-xs text-muted-foreground">{receiptData.receipts.length} of {INVOICE_RECEIPT_VERIFICATION_LIMIT} verifiable receipts. This limit applies to receipt entries, not the invoice amount.</p>}
      {receiptData?.evidence==="recorded"&&receiptData.receipts.length>=INVOICE_RECEIPT_VERIFICATION_LIMIT&&<p role="alert" className="text-sm">This invoice has reached the complete-history verification limit. Contact the business owner before recording another payment. An exact saved pending receipt may still be retried.</p>}
      <p className="text-xs text-muted-foreground">Money recorded by your team. Each receipt appears once. This is not bank or card settlement.</p>
    </section>
    <section className="space-y-2 rounded border p-3" aria-label="Customer payment instructions">
      <h3 className="font-semibold">Customer payment instructions</h3>
      <ErrorNotice error={instructions.error}/>
      {!instructionData?<p role="status" className="text-sm">Checking the invoice’s recorded payment instructions…</p>:
        instructionData.evidence==="configured"?<ul className="space-y-2 text-sm">{instructionData.methods.map(m=><li key={m.method}>
          <span className="font-medium">{m.method.replaceAll("_"," ")} · expected recipient: {m.recipientName}</span>
          {m.method==="payid"&&<p>PayID: {m.payidValue}</p>}
          {m.method==="bank_transfer"&&<p>BSB: {m.bankBsb!.slice(0,3)}-{m.bankBsb!.slice(3)} · Account: {m.bankAccountNumber}</p>}
          {m.paymentTerms&&<p>{m.paymentTerms}</p>}
          <p>{quoteMoney(invoiceBalance(i),i.currency)} due · reference {i.id}</p>
        </li>)}</ul>:instructionData.evidence==="not_issued"?<p className="text-sm text-muted-foreground">Payment instructions are captured when the invoice is issued.</p>:
        instructionData.evidence==="paid"?<p className="text-sm text-muted-foreground">This invoice is recorded as paid; new payment instructions are hidden.</p>:
        instructionData.evidence==="not_payable"?<p className="text-sm text-muted-foreground">This invoice is void; payment instructions are hidden.</p>:
        <p role="alert" className="text-sm">No direct payment methods were captured when this invoice was issued. Contact the business to confirm current instructions.</p>}
      <p className="text-xs text-muted-foreground">These are owner-confirmed, issue-time instructions. This platform does not process or verify settlement.</p>
    </section>
    <CustomerShareLink key={`${i.companyId}:${actorId}:${i.id}`} invoice={i} actorId={actorId} busy={locked}/>
    <CustomerCareEvidence key={`${i.companyId}:${actorId}:${i.clientId}:${i.workOrderId}`} invoice={i} actorId={actorId} busy={locked}/>
    {i.status==="draft"&&i.dueAt&&!actions.includes("issue")&&<p role="alert" className="text-sm">The due date has passed or is invalid. Issuance is unavailable; reconcile with the business owner.</p>}
    {!retry.payment&&!retry.error&&(confirm?<div className="space-y-2 rounded border p-3"><p>Confirm: {labels[confirm]}. This records the invoice status only; no message or refund is sent.</p><div className="flex gap-2"><Button disabled={locked||!actions.includes(confirm)} onClick={()=>status.mutate(confirm)}>Confirm</Button><Button variant="outline" disabled={locked} onClick={()=>setConfirm(null)}>Back</Button></div></div>:<div className="flex flex-wrap gap-2">{actions.map(a=><Button key={a} variant="outline" disabled={locked} onClick={()=>setConfirm(a)}>{labels[a]}</Button>)}</div>)}
    <ErrorNotice error={status.error}/><ErrorNotice error={error}/><ErrorNotice error={retry.error}/><ErrorNotice error={payment.error}/>
    {receipt&&<p role="status" className="break-all text-sm">Recorded payment receipt: {receipt}</p>}
    <ErrorNotice error={receiptWarning}/>
    {(canRecordPayment(i)||retry.payment||retry.error)&&<form onSubmit={record} className="space-y-3 border-t pt-4">
      <h3 className="font-semibold">Record payment received</h3>
      <p className="text-sm text-muted-foreground">Record only funds already received and checked by authorized staff. This does not charge a card, transfer funds or independently verify a bank statement. Pending receipts are saved for the originating user in this browser. Reconcile before changing devices or clearing browser data. Payment entry requires a secure browser supporting Web Locks and local storage.</p>
      {retry.payment?<p role="status" className="text-sm">Pending receipt: {quoteMoney(retry.payment.amountCents,retry.payment.currency)} · {retry.payment.method.replaceAll("_"," ")} · {retry.payment.receivedOn} · reference {retry.payment.reference}. Saved in this browser until confirmed. Retry the exact same request to avoid duplicate recording.</p>:<>
        <Label className="grid gap-2">Amount ({i.currency})<Input inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)} required disabled={locked||!!retry.error}/></Label>
        <Label className="grid gap-2">Method<select className="h-11 rounded border bg-background px-3" value={method} onChange={e=>setMethod(e.target.value as PaymentMethod)} disabled={locked||!!retry.error}>{paymentMethods.map(m=><option key={m} value={m}>{m.replaceAll("_"," ")}</option>)}</select></Label>
        <Label className="grid gap-2">Date received<Input type="date" value={receivedOn} onChange={e=>setReceivedOn(e.target.value)} required disabled={locked||!!retry.error}/></Label>
        <Label className="grid gap-2">Payment reference or cash receipt number<Input value={reference} maxLength={128} onChange={e=>setReference(e.target.value)} required disabled={locked||!!retry.error}/></Label>
        <Label className="grid gap-2">Evidence checked<Input value={evidenceNote} maxLength={1000} onChange={e=>setEvidenceNote(e.target.value)} placeholder="Bank statement entry or cash receipt checked" required disabled={locked||!!retry.error}/></Label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmedReceived} onChange={e=>setConfirmedReceived(e.target.checked)} required disabled={locked||!!retry.error}/><span>I confirm the funds were received and the evidence was checked by authorized staff.</span></label>
      </>}
      {retry.error?<p className="text-sm">Payment entry is disabled until the pending receipt can be reconciled safely.</p>:<Button type="submit" disabled={locked||newReceiptBlocked||(!retry.payment&&!confirmedReceived)}>{retry.payment?"Retry pending receipt":"Record receipt"}</Button>}
    </form>}
  </Card>;
}
function PaymentMethodSettings({companyId,actorId}:{companyId:string;actorId:string}){
  const client=useQueryClient(),scope={companyId,actorId};
  const [method,setMethod]=useState<DirectPaymentMethod>("payid");
  const [draft,setDraft]=useState({enabled:false,recipientName:"",payidValue:"",bankBsb:"",bankAccountNumber:"",paymentTerms:"",confirmedRecipient:false});
  const [error,setError]=useState<string|null>(null),[notice,setNotice]=useState<string|null>(null);
  const settings=useQuery({queryKey:["business-payment-method-settings",companyId,actorId],queryFn:async()=>
    verifiedServicePaymentMethods((await read<{data:unknown}>(paymentMethodSettingsPath,scope)).data,companyId),retry:false,staleTime:0,gcTime:0,refetchOnMount:"always",refetchOnWindowFocus:true,refetchInterval:60000});
  const current=settings.data?.find(s=>s.method===method);
  useEffect(()=>{setDraft({enabled:current?.enabled??false,recipientName:current?.recipientName??"",payidValue:current?.payidValue??"",
    bankBsb:current?.bankBsb??"",bankAccountNumber:current?.bankAccountNumber??"",paymentTerms:current?.paymentTerms??"",confirmedRecipient:false});
    setError(null);setNotice(null);
  },[method,current]);
  const save=useMutation({mutationFn:async()=>{
    verifyScope(scope);
    const body={...draft,currency:"AUD"};
    const result=await(await apiRequest("PUT",paymentMethodPath(method),body,{expectedCompanyId:companyId,expectedActorId:actorId})).json() as {data:unknown};
    verifyScope(scope);
    const saved=verifiedServicePaymentMethods({companyId,methods:[result.data]},companyId)[0];
    if(!saved||saved.method!==method)throw new Error("Payment settings response changed.");
    return saved;
  },onSuccess:async(saved)=>{setNotice(`${saved.method.replaceAll("_"," ")} settings saved at version ${saved.version}. Existing issued invoices keep their recorded recipient.`);setDraft({enabled:saved.enabled,recipientName:saved.recipientName,payidValue:saved.payidValue??"",bankBsb:saved.bankBsb??"",bankAccountNumber:saved.bankAccountNumber??"",paymentTerms:saved.paymentTerms,confirmedRecipient:false});await client.invalidateQueries({queryKey:["business-payment-method-settings",companyId,actorId]});},onError:e=>setError(message(e)),retry:false});
  const locked=settings.isFetching||save.isPending;
  const submit=(e:FormEvent)=>{e.preventDefault();setError(null);setNotice(null);try{verifyScope(scope);if(locked)throw new Error("Refresh payment settings before saving.");if(draft.enabled&&!draft.confirmedRecipient)throw new Error("Confirm the recipient details before enabling this method.");save.mutate();}catch(e){setError(message(e));}};
  return <Card className="space-y-3 p-4 md:p-6"><h2 className="text-lg font-semibold">Direct payment instructions</h2>
    <p className="text-sm text-muted-foreground">Set up PayID, bank transfer or cash instructions for customers. Only the current company owner can view or change these details. Confirming records your check; Titan Zero does not verify account ownership with a bank or PayID provider. An invoice keeps the instructions that were active when it was issued.</p>
    <ErrorNotice error={settings.error}/><ErrorNotice error={error}/>{notice&&<p role="status" className="text-sm">{notice}</p>}
    {settings.isPending||settings.isFetching?<p role="status">Checking current owner authority for payment settings…</p>:settings.isError?<p role="alert" className="text-sm">Owner payment settings are unavailable for this session. Sign in as the current company owner and refresh.</p>:<form className="space-y-3" onSubmit={submit}>
      <Label className="grid gap-2">Method<select className="h-11 rounded border bg-background px-3" value={method} onChange={e=>setMethod(e.target.value as DirectPaymentMethod)} disabled={locked}>{directPaymentMethods.map(m=><option key={m} value={m}>{m.replaceAll("_"," ")}</option>)}</select></Label>
      <Label className="flex items-center gap-2"><input type="checkbox" checked={draft.enabled} onChange={e=>setDraft(v=>({...v,enabled:e.target.checked,confirmedRecipient:false}))} disabled={locked}/>Offer this method on invoices issued from now on</Label>
      <Label className="grid gap-2">Expected recipient name<Input value={draft.recipientName} maxLength={200} onChange={e=>setDraft(v=>({...v,recipientName:e.target.value}))} disabled={locked} required={draft.enabled}/></Label>
      {method==="payid"&&<Label className="grid gap-2">PayID (email, phone or business identifier)<Input value={draft.payidValue} maxLength={254} onChange={e=>setDraft(v=>({...v,payidValue:e.target.value}))} disabled={locked} required={draft.enabled}/></Label>}
      {method==="bank_transfer"&&<><Label className="grid gap-2">BSB (six digits)<Input inputMode="numeric" value={draft.bankBsb} maxLength={6} onChange={e=>setDraft(v=>({...v,bankBsb:e.target.value.replace(/\D/g,"")}))} disabled={locked} required={draft.enabled}/></Label><Label className="grid gap-2">Account number<Input inputMode="numeric" value={draft.bankAccountNumber} maxLength={10} onChange={e=>setDraft(v=>({...v,bankAccountNumber:e.target.value.replace(/\D/g,"")}))} disabled={locked} required={draft.enabled}/></Label></>}
      <Label className="grid gap-2">Payment terms or instructions<Input value={draft.paymentTerms} maxLength={2000} onChange={e=>setDraft(v=>({...v,paymentTerms:e.target.value}))} disabled={locked}/></Label>
      {draft.enabled&&<Label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={draft.confirmedRecipient} onChange={e=>setDraft(v=>({...v,confirmedRecipient:e.target.checked}))} disabled={locked} required/><span>I have checked that these details belong to my business and are the intended payment recipient.</span></Label>}
      <p className="text-xs text-muted-foreground">Issued invoice references use the invoice ID. Direct transfer fees may vary. Do not claim zero total cost unless verified.</p>
      <Button type="submit" disabled={locked||settings.isError}>Save {method.replaceAll("_"," ")} settings</Button>
    </form>}
  </Card>;
}
function Workspace({companyId,actorId,isOwner}:{companyId:string;actorId:string;isOwner:boolean}){
  const client=useQueryClient();
  const scope={companyId,actorId};
  const [scopeLost,setScopeLost]=useState(false);
  const creating=useRef(false);
  useEffect(()=>{
    const check=()=>{try{verifyScope({companyId,actorId});}catch{setScopeLost(true);}};
    check();window.addEventListener("storage",check);window.addEventListener("focus",check);
    return()=>{window.removeEventListener("storage",check);window.removeEventListener("focus",check);};
  },[companyId,actorId]);
  const [selected,setSelected]=useState<string|null>(()=>linkedRecord(window.location.search,companyId));
  const [offset,setOffset]=useState(0);
  const [reference,setReference]=useState("");
  const [linkedQuoteReference]=useState(()=>linkedInvoiceQuote(window.location.search,companyId));
  const [quoteId,setQuoteId]=useState(linkedQuoteReference);
  const [due,setDue]=useState("");
  const [error,setError]=useState<string|null>(null);
  const [notice,setNotice]=useState<string|null>(null);
  const queryOptions={retry:false,staleTime:0,refetchOnMount:"always" as const,refetchOnWindowFocus:true,enabled:!scopeLost};
  const invoices=useQuery({queryKey:["business-invoices",companyId,actorId,offset],queryFn:async()=>{
    const rows=scopedRows((await read<{data:Invoice[]}>(invoiceListPath(offset),scope)).data,companyId);
    rows.forEach(invoiceBalance);return rows;
  },...queryOptions});
  const quotes=useQuery({queryKey:["business-quotes",companyId,actorId,"invoice-candidates"],queryFn:async()=>scopedRows((await read<{data:Quote[]}>(quotesPath,scope)).data,companyId),...queryOptions});
  const jobs=useQuery({queryKey:["business-jobs",companyId,actorId,"invoice-candidates"],queryFn:async()=>scopedRows((await read<{data:Job[]}>(jobsPath,scope)).data,companyId),...queryOptions});
  const detail=useQuery({queryKey:["business-invoice-detail",companyId,actorId,selected],queryFn:async()=>{
    if(!selected)throw new Error("Select an invoice.");
    return verifiedInvoice((await read<{data:Invoice}>(invoiceDetailPath(selected),scope)).data,companyId,selected);
  },...queryOptions,enabled:!scopeLost&&selected!==null});
  const refresh=()=>Promise.all([
    client.invalidateQueries({queryKey:["business-invoices",companyId]}),
    client.invalidateQueries({queryKey:["business-invoice-detail",companyId]}),
    client.invalidateQueries({queryKey:["business-invoice-receipts",companyId]}),
    client.invalidateQueries({queryKey:["business-invoice-share",companyId]}),
    client.invalidateQueries({queryKey:["invoice-payment-instructions",companyId]}),
    client.invalidateQueries({queryKey:["customer-care-evidence",companyId,actorId]}),
    client.invalidateQueries({queryKey:["business-job-completion-review",companyId,actorId]}),
    client.invalidateQueries({queryKey:["business-job-financial",companyId,actorId]}),
    client.invalidateQueries({queryKey:["overdue-task-settings",companyId,actorId]}),
  ]);
  const create=useMutation({
    mutationFn:async(op:{quote:Quote;body:ReturnType<typeof duePayload>})=>{
      verifyScope(scope);
      const result=await(await apiRequest("POST",quoteInvoicePath(op.quote.id),op.body,{expectedCompanyId:companyId,expectedActorId:actorId})).json() as {data:unknown};
      verifyScope(scope);
      return verifyInvoiceCreation(result.data,companyId,op.quote,op.body.dueAt);
    },
    onSuccess:async(result)=>{setSelected(result.invoice.id);setQuoteId("");setDue("");setNotice(result.created?"Draft invoice created.":"Existing invoice recovered; no duplicate created.");await refresh();},
    onError:async()=>{await refresh();},
    onSettled:()=>{creating.current=false;},
    retry:false,
  });
  const ready=quotes.isSuccess&&quotes.isFetchedAfterMount&&jobs.isSuccess&&jobs.isFetchedAfterMount&&invoices.isSuccess&&invoices.isFetchedAfterMount;
  const busy=create.isPending||invoices.isFetching;
  const candidates=ready?invoiceCandidates(quotes.data,jobs.data,invoices.data??[],companyId):[];
  const linkedInvoice=invoices.isSuccess&&invoices.isFetchedAfterMount&&!invoices.isFetching
    ?linkedExistingInvoice(quoteId,invoices.data,companyId):null;
  // Direct-link review is read-only. Do not add an older quote to candidates:
  // the current invoice page cannot establish that no invoice already exists.
  const linkedReviewActive=!scopeLost&&!!linkedQuoteReference&&quoteId===linkedQuoteReference&&ready&&
    !quotes.isFetching&&!jobs.isFetching&&!invoices.isFetching&&!linkedInvoice&&!candidates.some(q=>q.id===linkedQuoteReference);
  const linkedReview=useQuery({queryKey:["invoice-linked-quote-review",companyId,actorId,linkedQuoteReference],queryFn:async()=>{
    const q=checkedLinkedQuoteForReview((await read<{data:unknown}>(quoteDetailPath(linkedQuoteReference),scope)).data,linkedQuoteReference,companyId);
    const j=q.status==="approved"&&q.workOrderId?verifiedJobDetail((await read<{data:unknown}>(jobDetailPath(q.workOrderId),scope)).data,companyId,q.workOrderId):null;
    return exactLinkedInvoiceReview(q,j,linkedQuoteReference,companyId);
  },...queryOptions,enabled:linkedReviewActive});
  const linkedReviewData=linkedReviewActive&&linkedReview.isSuccess&&linkedReview.isFetchedAfterMount&&!linkedReview.isFetching?linkedReview.data:null;
  const chosen=detail.isSuccess&&detail.isFetchedAfterMount?detail.data:undefined;
  const submit=(e:FormEvent)=>{
    e.preventDefault();setError(null);setNotice(null);
    if(creating.current)return;
    try{verifyScope(scope);const quote=candidates.find(q=>q.id===quoteId);
      if(scopeLost||busy||quotes.isFetching||jobs.isFetching||!quote)throw new Error("Refresh and select a completed matching job.");
      const body=duePayload(due);creating.current=true;create.mutate({quote,body});
    }catch(e){creating.current=false;setError(message(e));}
  };
  if(scopeLost)return <p role="alert">Your company or user session changed. Reload the invoice workspace.</p>;
  try{verifyScope(scope);}catch{return <p role="alert">Your company or user session changed. Reload the invoice workspace.</p>;}
  return <div className="space-y-5"><header><h1 className="text-2xl font-semibold">Service invoices</h1><p className="text-muted-foreground">Create invoices from completed jobs and track money received. Separate from platform subscription billing.</p></header>
    {isOwner&&<PaymentMethodSettings companyId={companyId} actorId={actorId}/>}
    <ErrorNotice error={invoices.error}/><ErrorNotice error={quotes.error}/><ErrorNotice error={jobs.error}/><ErrorNotice error={create.error}/><ErrorNotice error={error}/>
    {notice&&<p role="status">{notice}</p>}
    <Button variant="outline" disabled={busy&&invoices.isFetching} onClick={()=>void Promise.all([invoices.refetch(),quotes.refetch(),jobs.refetch(),...(selected?[detail.refetch()]:[])])}>Refresh records</Button>
    <Card className="space-y-3 p-4 md:p-6"><h2 className="text-lg font-semibold">Create or reopen draft invoice</h2>
      <form onSubmit={submit} className="space-y-3">
        <Label className="grid gap-2">Approved quote with completed job<select className="h-11 rounded border bg-background px-3" value={candidates.some(q=>q.id===quoteId)?quoteId:""} onChange={e=>setQuoteId(e.target.value)} disabled={!ready||busy||quotes.isFetching||jobs.isFetching} required><option value="">Choose completed work</option>{candidates.map(q=><option key={q.id} value={q.id}>{jobs.data?.find(j=>j.id===q.workOrderId)?.title??q.serviceName??q.id} · {quoteMoney(q.totalCents,q.currency)}</option>)}</select></Label>
        {linkedInvoice?<div className="space-y-2 rounded-md border p-3 text-sm">
          <p role="status" className="break-all">Existing invoice for the linked quote: {linkedInvoice.id}</p>
          <Button type="button" variant="outline" disabled={busy} onClick={()=>{if(!busy)setSelected(linkedInvoice.id);}}>Open existing invoice</Button>
        </div>:ready&&!quotes.isFetching&&!jobs.isFetching&&!invoices.isFetching&&quoteId&&!candidates.some(q=>q.id===quoteId)&&<p role="status" className="text-sm">The linked quote is not an eligible invoice candidate in these records. It may already have an invoice, require job completion, or be outside the recent list. Choose eligible work or find an existing invoice below.</p>}
        {linkedReviewActive&&<div className="space-y-2 rounded-md border p-3 text-sm" aria-label="Linked quote review">
          <p className="font-medium">Review linked work outside the current candidates</p>
          {linkedReviewData?<>
            <p>{linkedReviewData.matchingCompletedWork?"The exact linked quote and completed job match.":"Eligible completed work could not be established for this quote."}</p>
            <div className="flex flex-wrap gap-2"><BusinessRecordLink kind="quote" id={linkedReviewData.quoteId} companyId={companyId} disabled={busy}/>{linkedReviewData.jobId&&<BusinessRecordLink kind="job" id={linkedReviewData.jobId} companyId={companyId} disabled={busy}/>}</div>
            <p>Invoice existence cannot be established from the current page. Review existing invoices; no invoice can be created from this read-only review.</p>
          </>:<p role="status">{linkedReview.isFetching?"Checking exact linked quote and job…":"The linked quote and job could not be verified. No invoice can be created from this review."}</p>}
        </div>}
        {ready&&candidates.length===0&&<p className="text-sm text-muted-foreground">No eligible completed job in the current records.</p>}
        <Label className="grid gap-2">Optional due date (device local time)<Input type="datetime-local" value={due} onChange={e=>setDue(e.target.value)} disabled={busy}/></Label>
        <Button type="submit" disabled={busy||quotes.isFetching||jobs.isFetching||!candidates.some(q=>q.id===quoteId)}>Create or reopen invoice</Button>
      </form>
      <p className="text-xs text-muted-foreground">Quote/job selection uses 100 recent records per category. Invoice pages and exact reference lookup are available below. The server rechecks approved quote, completed job and immutable totals, and returns the existing invoice on retry.</p>
    </Card>
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(16rem,1fr)_minmax(0,2fr)]"><Card className="space-y-3 p-4 md:p-6"><h2 className="text-lg font-semibold">Invoices</h2>
      <form className="space-y-2" onSubmit={e=>{e.preventDefault();setError(null);try{invoiceDetailPath(reference.trim());setSelected(reference.trim().toLowerCase());}catch(err){setError(message(err));}}}><Label className="grid gap-2">Find exact invoice reference<Input value={reference} onChange={e=>setReference(e.target.value)} maxLength={36}/></Label><Button type="submit" variant="outline" disabled={create.isPending}>Find invoice</Button></form>
      <div className="flex items-center gap-2"><Button variant="outline" disabled={offset===0||invoices.isFetching} onClick={()=>setOffset(v=>Math.max(0,v-invoicePageSize))}>Previous</Button><span className="text-xs">Page {offset/invoicePageSize+1}</span><Button variant="outline" disabled={invoices.isFetching||!invoices.isSuccess||invoices.data.length<invoicePageSize||offset>=100000} onClick={()=>setOffset(v=>v+invoicePageSize)}>Next</Button></div>
      {invoices.isPending&&<p role="status">Loading invoices…</p>}
      {invoices.isSuccess&&invoices.data.length===0&&<p>No invoices on this page.</p>}
      {invoices.isSuccess&&invoices.data.map(i=><button key={i.id} type="button" disabled={create.isPending} aria-pressed={selected===i.id} className="block w-full rounded border p-3 text-left hover:bg-muted" onClick={()=>setSelected(i.id)}><span className="block font-medium break-words">{jobs.data?.find(j=>j.id===i.workOrderId)?.title??"Invoice "+i.id.slice(0,8)}</span><span className="text-sm">{i.status==="sent"?"Issued":i.status} · {quoteMoney(i.totalCents,i.currency)}</span></button>)}
    </Card>{chosen?<InvoiceEditor key={chosen.id} invoice={chosen} actorId={actorId} isOwner={isOwner} refresh={refresh} busy={busy||detail.isFetching}/>:<Card className="space-y-2 p-6"><ErrorNotice error={detail.error}/>{detail.isFetching?<p role="status">Loading invoice…</p>:<p>Select an invoice to view status and record received payments.</p>}</Card>}</div>
  </div>;
}
export default function BusinessInvoicesPage(){
  const companies=useQuery({queryKey:["/api/auth/companies"],queryFn:()=>read<CompanyList>("/api/auth/companies"),retry:false,refetchOnMount:"always"});
  if(companies.isPending)return <p role="status">Checking company…</p>;
  if(companies.isError)return <div className="space-y-3"><ErrorNotice error={companies.error}/><Button onClick={()=>void companies.refetch()}>Try again</Button></div>;
  const active=companies.data?.companies.find(c=>c.id===companies.data?.activeCompanyId);
  if(!active||!canRemoveCustomer(active.role))return <p role="alert">A company owner or administrator is required to manage service invoices.</p>;
  let actorId:string;
  try{actorId=workspaceActorId(AuthStorage.getAuthHeader(),active.id);}catch(e){return <ErrorNotice error={e}/>;}
  return <Workspace key={active.id+":"+actorId} companyId={active.id} actorId={actorId} isOwner={active.role==="owner"}/>;
}
