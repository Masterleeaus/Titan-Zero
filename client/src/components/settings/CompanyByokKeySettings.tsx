import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError, apiRequest } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization, workspaceActorId } from "@/lib/workspace-company-request";

type CompanyList = { activeCompanyId: string | null; companies: Array<{ id: string; role: string | null }> };
type Status = { stored: boolean; enabled: boolean; revision: number | null };
type Action = "store" | "enable" | "disable" | "remove";
const path = "/api/workforce/company-byok-key";

function readStatus(value: unknown, companyId: string, actorId: string): Status {
  if (!value || typeof value !== "object") throw Error("Invalid provider key status.");
  const response = value as {companyId?:unknown;actorId?:unknown;status?:unknown};
  if (response.companyId!==companyId || response.actorId!==actorId || !response.status || typeof response.status!=="object") throw Error("Provider key status unavailable.");
  const {stored,enabled,revision}=response.status as Record<string,unknown>;
  if (typeof stored!=="boolean" || typeof enabled!=="boolean" || (enabled&&!stored) ||
      (revision!==null && (typeof revision!=="number" || !Number.isInteger(revision) || revision<0 || revision>2147483647))) throw Error("Invalid provider key status.");
  return {stored,enabled,revision:typeof revision==="number"?revision:null};
}

function checkedChange(value: unknown, companyId: string, actorId: string, action: Action, previous: Status) {
  const status=readStatus(value,companyId,actorId);
  let stored=true;
  if(action==="remove")stored=false;
  if(action==="disable")stored=previous.stored;
  if(status.revision!==(previous.revision??0)+1 || status.enabled!==(action==="enable") || status.stored!==stored)throw Error("Unverified provider key receipt.");
  return status;
}
function KeyStatusSummary({status}:{status:Status}) {
  return <p>Key stored: {status.stored?"Yes":"No"}. Connection setting: {status.enabled?"Enabled":"Disabled"}.</p>;
}

function refusal(failure:unknown) {
  if (failure instanceof ApiError) {
    const reason=(failure.data as {error?:unknown}|undefined)?.error;
    if(reason==="entitlement_required")return "An active paid BYOK plan is required before enabling this key.";
    if(reason==="budget_required")return "Set a positive monthly AUD ceiling before enabling your key.";
    if(reason==="key_required")return "Save a usable key before enabling it.";
    if(failure.status===409)return "The provider key settings changed. Reload and review before trying again.";
  }
  return "The change could not be confirmed. Reload provider key status.";
}

export function CompanyByokKeySettings() {
  const companies=useQuery({
    queryKey:["/api/auth/companies"],
    queryFn:async()=>(await apiRequest("GET","/api/auth/companies")).json() as Promise<CompanyList>,
    retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true,
  });
  if(!companies.isSuccess||companies.isFetching)return null;
  const active=companies.data.companies.find(c=>c.id===companies.data.activeCompanyId);
  if(active?.role!=="owner") return null;
  let actorId:string;
  try{actorId=workspaceActorId(AuthStorage.getAuthHeader(),active.id);}catch{return null;}
  return <KeyEditor key={`${active.id}:${actorId}`} companyId={active.id} actorId={actorId}/>;
}

function KeyEditor({companyId,actorId}:{companyId:string;actorId:string}) {
  const [entry,setEntry]=useState("");
  const [busy,setBusy]=useState(false);
  const [valid,setValid]=useState(true);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [uncertain,setUncertain]=useState(false);
  const queryClient=useQueryClient();
  const guard=useRef(false);
  const alive=useRef(true);
  const queryKey=["company-byok-key",companyId,actorId];
  const scope={expectedCompanyId:companyId,expectedActorId:actorId};
  function verify(){checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),companyId,actorId);}
  useEffect(()=>{
    alive.current=true;
    const sync=()=>{try{verify();setValid(true);}catch{setEntry("");setValid(false);setNotice("");}};
    sync();window.addEventListener("storage",sync);window.addEventListener("focus",sync);
    return ()=>{alive.current=false;window.removeEventListener("storage",sync);window.removeEventListener("focus",sync);};
  },[companyId,actorId]);
  const query=useQuery({
    queryKey,queryFn:async()=>{
      verify();const response=await apiRequest("GET",path,undefined,scope);
      const data:unknown=await response.json();verify();return readStatus(data,companyId,actorId);
    },
    enabled:valid,retry:false,staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:true,
  });
  const locked=busy||query.isFetching||!query.isSuccess||!valid||uncertain;
  async function change(action:Action){
    if(locked||guard.current||query.data===undefined)return;
    guard.current=true;setBusy(true);setError("");setNotice("");
    // No credential in the query cache or mutation state; clear the password
    // input immediately. The key never returns from the API.
    const submitted=entry;setEntry("");
    try{
      verify();
      const payload={action,expectedRevision:query.data.revision,...(action==="store"?{key:submitted}:{})};
      const response=await apiRequest("PUT",path,payload,scope);
      const data:unknown=await response.json();verify();
      const status=checkedChange(data,companyId,actorId,action,query.data);
      queryClient.setQueryData(queryKey,status);
      if(alive.current)setNotice("Provider key settings saved. No provider call was made.");
    }catch(failure){
      if(alive.current){setError(refusal(failure));setUncertain(true);await query.refetch();}
    }finally{guard.current=false;if(alive.current)setBusy(false);}
  }
  return <Card className="space-y-3 p-5">
    <h2 className="text-xl font-semibold">Use your own OpenAI key</h2>
    <p className="text-sm text-muted-foreground">The key is encrypted server-side. Save or rotate it with provider use disabled, then explicitly enable it if your paid BYOK plan and monthly company budget permit. Every model request still needs current entitlement, budget, request limits and authority. No key is returned, and setup does not test or call OpenAI.</p>
    {!valid&&<p role="alert">Your company or user session changed. Reload Settings.</p>}
    {query.isPending&&<p role="status">Checking key status…</p>}
    {query.isError&&<div><p role="alert">Provider key status unavailable.</p><Button onClick={()=>void query.refetch()}>Reload status</Button></div>}
    {valid&&query.data&&<>
      <KeyStatusSummary status={query.data}/>
      <form className="space-y-2" onSubmit={event=>{event.preventDefault();void change("store");}}>
        <Label htmlFor="company-provider-key">New key</Label>
        <Input id="company-provider-key" type="password" autoComplete="off" maxLength={4096} value={entry} onChange={e=>setEntry(e.target.value)} disabled={locked}/>
        <Button type="submit" disabled={locked||!entry}>Save key disabled</Button>
      </form>
      <div className="flex flex-wrap gap-2">
        <Button disabled={locked||!query.data.stored||query.data.enabled} onClick={()=>void change("enable")}>Enable saved key</Button>
        <Button variant="outline" disabled={locked||!query.data.enabled} onClick={()=>void change("disable")}>Disable</Button>
        <Button variant="outline" disabled={locked||!query.data.stored} onClick={()=>void change("remove")}>Remove local key</Button>
      </div>
      <p className="text-xs text-muted-foreground">Removing the local key does not revoke it at OpenAI. Manage its provider-side lifecycle in your OpenAI account.</p>
    </>}
    {uncertain&&<Button disabled={busy||query.isFetching||!query.isSuccess} onClick={()=>{setUncertain(false);setError("");}}>Review saved status before another change</Button>}
    {error&&<p role="alert">{error}</p>}
    {notice&&<p role="status">{notice}</p>}
  </Card>;
}
