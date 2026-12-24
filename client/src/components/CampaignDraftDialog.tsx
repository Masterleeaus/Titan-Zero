import {useState} from "react";
import {useMutation} from "@tanstack/react-query";
import {Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle} from "@/components/ui/dialog";
import {Input} from "@/components/ui/input";
import {Textarea} from "@/components/ui/textarea";
import {Label} from "@/components/ui/label";
import {Button} from "@/components/ui/button";
import {apiRequest,queryClient} from "@/lib/queryClient";
import {scopedCampaignContactAction,campaignMatchesWorkspace} from "@/lib/scoped-campaign-contacts";
import {checkedWorkspaceAuthorization} from "@/lib/workspace-company-request";
import {AuthStorage} from "@/lib/auth-storage";

const TYPES=["Lead Qualification","Feedback Collection","Promotional","Payment Reminder","Event Promotion","Survey"];
type Draft={id:string;companyId?:string|null;userId?:string|null;name:string;type:string;goal?:string|null;canManageDraft?:boolean};
type Workspace={companyId:string;actorId:string;manager:boolean};
export function CampaignDraftDialog({workspace,draft,onClose}:{workspace:Workspace;draft?:Draft;onClose:()=>void}){
  const [name,setName]=useState(draft?.name??""),[type,setType]=useState(draft?.type??TYPES[0]),[goal,setGoal]=useState(draft?.goal??"");
  const canSave=workspace.manager&&!!workspace.companyId&&!!workspace.actorId&&(!draft||(draft.canManageDraft&&campaignMatchesWorkspace(workspace,draft)));
  const save=useMutation({mutationFn:async()=>{
    if(!canSave)throw new Error("Select a verified inert draft in your current company.");
    const scope=scopedCampaignContactAction(workspace,draft);
    const response=await apiRequest(draft?"PATCH":"POST",draft?`/api/campaigns/${draft.id}`:"/api/campaigns",{name,type,goal:goal||null},scope);
    const row=await response.json() as Draft;
    checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(),scope.expectedCompanyId,scope.expectedActorId);
    if(!campaignMatchesWorkspace(workspace,row)||draft&&row.id!==draft.id)throw new Error("Campaign response did not match the active workspace.");
    return row;
  },onSuccess:()=>{void queryClient.invalidateQueries({queryKey:["/api/campaigns",workspace.companyId,workspace.actorId]});onClose();}});
  return <Dialog open onOpenChange={open=>{if(!open)onClose();}}><DialogContent>
    <DialogHeader><DialogTitle>{draft?"Edit campaign draft":"Create campaign draft"}</DialogTitle><DialogDescription>Save a private metadata draft only. Agent setup, schedules, provider links and dispatch are not activated.</DialogDescription></DialogHeader>
    <form className="space-y-4" onSubmit={event=>{event.preventDefault();save.mutate();}}>
      <div><Label htmlFor="draft-name">Name</Label><Input id="draft-name" value={name} onChange={event=>setName(event.target.value)} maxLength={120} required/></div>
      <div><Label htmlFor="draft-type">Type</Label><select id="draft-type" className="block w-full rounded border bg-background p-2" value={type} onChange={event=>setType(event.target.value)}>{TYPES.map(value=><option key={value}>{value}</option>)}</select></div>
      <div><Label htmlFor="draft-goal">Goal (optional)</Label><Textarea id="draft-goal" value={goal} onChange={event=>setGoal(event.target.value)} maxLength={2000}/></div>
      {save.isError&&<p role="alert" className="text-destructive">{save.error.message}</p>}
      <div className="flex justify-end gap-2"><Button variant="outline" type="button" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!canSave||!name.trim()||save.isPending}>{save.isPending?"Saving...":"Save draft"}</Button></div>
    </form>
  </DialogContent></Dialog>;
}
