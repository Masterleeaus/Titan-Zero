/**
 * /invite/:token (#471 phase 3). Membership acceptance is separate from
 * switching the current workspace. A consumed invitation is never retried
 * automatically after a lost or ambiguous reply.
 */
import { useEffect, useRef, useState } from "react";
import { useParams, Link } from "wouter";
import { useTranslation } from "react-i18next";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ensureValidToken } from "@/lib/queryClient";
import { withAuthDeadline } from "@/lib/auth-transport";
import { workspaceIdentity, workspaceNativeActor } from "@/lib/workspace-company-request";
import { AuthStorage } from "@/lib/auth-storage";

export const PENDING_INVITE_KEY = "pendingInviteToken";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validInviteToken=(v:string)=>/^[0-9a-f]{64}$/.test(v);
function currentNativeInviteSession(){
  const native=AuthStorage.getToken(),team=AuthStorage.getTeamToken(),header=AuthStorage.getAuthHeader();
  if(!native||team||header!=="Bearer "+native||AuthStorage.isSessionTimedOut())return null;
  const actorId=workspaceNativeActor(header);
  return actorId?{native,team,header,actorId}:null;
}
function sameInviteSession(original:NonNullable<ReturnType<typeof currentNativeInviteSession>>){
  const current=currentNativeInviteSession();
  return !!current&&current.native===original.native&&current.team===original.team&&current.header===original.header&&current.actorId===original.actorId;
}
async function inviteKey(token:string,actorId:string){
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
  return "titan.invite.outcome.v1:"+JSON.stringify([actorId,Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("")]);
}
function clearPendingInvite(token:string){
  try{if(sessionStorage.getItem(PENDING_INVITE_KEY)===token)sessionStorage.removeItem(PENDING_INVITE_KEY);}catch{/* Storage cleanup is not membership outcome. */}
}
type InviteState="checking"|"idle"|"working"|"joined"|"unknown"|"unavailable"|"mismatch"|"invalid";
function SignedInvitation({token,actorId}:{token:string;actorId:string}){
  const {t}=useTranslation();
  const [state,setState]=useState<InviteState>("checking");
  const [receiptKey,setReceiptKey]=useState<string|null>(null);
  const inFlight=useRef(false),mounted=useRef(true);
  useEffect(()=>{
    mounted.current=true;let cancelled=false;
    void(async()=>{try{const key=await inviteKey(token,actorId);const marker=sessionStorage.getItem(key);if(!cancelled){setReceiptKey(key);setState(marker===null?"idle":marker==="joined"?"joined":marker==="invalid"?"invalid":"unknown");}}catch{if(!cancelled)setState("unavailable");}})();
    return()=>{cancelled=true;mounted.current=false;};
  },[token,actorId]);
  const accept = async () => {
    if(state!=="idle"||inFlight.current||!receiptKey)return;
    const original=currentNativeInviteSession();
    if(!original||original.actorId!==actorId||!validInviteToken(token))return;
    inFlight.current=true;setState("working");let dispatched=false;
    const show=(outcome:InviteState)=>{if(mounted.current)setState(outcome);};
    try{
      if(!await ensureValidToken()||!sameInviteSession(original)||!mounted.current){show("unavailable");return;}
      const stored=sessionStorage.getItem(receiptKey);
      if(stored!==null){show(stored==="joined"?"joined":stored==="invalid"?"invalid":"unknown");return;}
      sessionStorage.setItem(receiptKey,"unknown");
      if(sessionStorage.getItem(receiptKey)!=="unknown")throw Error("Invitation recovery unavailable");
      if(!sameInviteSession(original)||!mounted.current){sessionStorage.removeItem(receiptKey);show("unavailable");return;}
      dispatched=true;
      const reply=await withAuthDeadline(async signal=>{
        const response=await fetch("/api/invitations/accept",{method:"POST",headers:{"Content-Type":"application/json",Authorization:original.header},credentials:"same-origin",cache:"no-store",redirect:"error",signal,body:JSON.stringify({token})});
        const body:unknown=await response.json();return {ok:response.ok,status:response.status,body};
      });
      const body=reply.body as {success?:unknown;companyId?:unknown;role?:unknown;code?:unknown}|null;
      if(reply.ok&&body?.success===true&&typeof body.companyId==="string"&&uuid.test(body.companyId)&&(body.role==="member"||body.role==="admin")){
        try{sessionStorage.setItem(receiptKey,"joined");}catch{/* unknown marker remains conservative */}
        clearPendingInvite(token);show("joined");return;
      }
      if(!reply.ok&&reply.status===403&&body?.code==="INVITATION_EMAIL_MISMATCH"){
        try{if(sessionStorage.getItem(receiptKey)==="unknown")sessionStorage.removeItem(receiptKey);}catch{/* preserve uncertainty if cleanup fails */}
        show("mismatch");return;
      }
      if(!reply.ok&&((reply.status===400&&body?.code==="INVALID_INVITATION")||(reply.status===404&&body?.code==="INVITATION_NOT_FOUND")||(reply.status===410&&(body?.code==="INVITATION_EXPIRED"||body?.code==="INVITATION_REVOKED")))){
        try{sessionStorage.setItem(receiptKey,"invalid");}catch{/* keep conservative unknown marker */}
        clearPendingInvite(token);show("invalid");return;
      }
      clearPendingInvite(token);show("unknown");
    }catch{if(dispatched){clearPendingInvite(token);show("unknown");}else show("unavailable");}
    finally{inFlight.current=false;}
  };

  const current=currentNativeInviteSession();
  if(!current||current.actorId!==actorId)return <p role="alert">{t("invite.sessionChanged",{defaultValue:"Your sign-in changed. Reopen the invitation using the invited account."})}</p>;
  if(state==="joined")return <>
    <p role="status">{t("invite.joined",{defaultValue:"Your company membership was accepted. Your current workspace has not been switched."})}</p>
    <p>{t("invite.chooseCompany",{defaultValue:"Open the app and choose the new company in the account menu. If the company is not shown, sign out and sign in again."})}</p>
    {workspaceIdentity(current.header)?<a className="underline" href="/app">{t("invite.openApp",{defaultValue:"Open app"})}</a>:<a className="underline" href="/login">{t("invite.signIn",{defaultValue:"Sign in again"})}</a>}
  </>;
  if(state==="unknown")return <>
    <p role="alert">{t("invite.unknown",{defaultValue:"We could not confirm this invitation's outcome. Check your company list or ask the inviter before trying another invitation."})}</p>
    {workspaceIdentity(current.header)?<a className="underline" href="/app">{t("invite.openApp",{defaultValue:"Open app"})}</a>:<a className="underline" href="/login">{t("invite.signIn",{defaultValue:"Sign in again"})}</a>}
  </>;
  if(state==="invalid")return <p role="alert">{t("invite.invalidOrExpired",{defaultValue:"This invitation is invalid, expired or cancelled. Ask the inviter for a new link."})}</p>;
  if(state==="mismatch")return <p role="alert">{t("invite.emailMismatch",{defaultValue:"This invitation belongs to a different email address. Sign out and sign in with the invited address, then reopen the link."})}</p>;
  if(state==="unavailable")return <p role="alert">{t("invite.unavailable",{defaultValue:"The invitation could not be prepared. Reopen this link in a browser that can store its recovery state."})}</p>;
  return <>
    <p className="text-base">{t("invite.acceptHelp",{defaultValue:"Accept to join the company. You can switch between companies from the account menu."})}</p>
    <Button className="h-11 text-base" onClick={()=>void accept()} disabled={state!=="idle"} data-testid="button-accept-invite">{t("invite.accept",{defaultValue:"Accept invitation"})}</Button>
  </>;
}
export default function AcceptInvitation(){
  const {t}=useTranslation(),params=useParams<{token?:string}>();
  const token=params?.token??"";
  const current=currentNativeInviteSession();
  const activeActor=current?.actorId??null;
  const [,refresh]=useState(0);
  useEffect(()=>{
    const check=()=>refresh(value=>value+1);
    window.addEventListener("storage",check);window.addEventListener("focus",check);
    const timer=window.setInterval(check,1000);
    return()=>{window.removeEventListener("storage",check);window.removeEventListener("focus",check);window.clearInterval(timer);};
  },[]);
  useEffect(()=>{
    if(!activeActor&&validInviteToken(token)){try{sessionStorage.setItem(PENDING_INVITE_KEY,token);}catch{/* Reopen the link after sign-in if storage is unavailable. */}}
  },[token,activeActor]);
  return <div className="min-h-screen flex items-center justify-center p-6">
    <Card className="p-8 max-w-md w-full space-y-6">
      <h1 className="text-2xl font-semibold">{t("invite.title",{defaultValue:"You're invited"})}</h1>
      {!validInviteToken(token)?<p role="alert">{t("invite.invalid",{defaultValue:"This invitation link is invalid."})}</p>:!current?<>
        <p className="text-base">{t("invite.signInFirst",{defaultValue:"Sign in, or create an account, with the email address the invitation was sent to. You'll come back here to accept."})}</p>
        <div className="flex gap-3"><Link href="/login"><Button className="h-11 text-base">{t("invite.signIn",{defaultValue:"Sign in"})}</Button></Link><Link href="/register"><Button variant="outline" className="h-11 text-base">{t("invite.register",{defaultValue:"Create account"})}</Button></Link></div>
      </>:<SignedInvitation key={token+":"+current.actorId} token={token} actorId={current.actorId}/>}
    </Card>
  </div>;
}
