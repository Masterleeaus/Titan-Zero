/**
 * Lead inbox (#358) and Zapier and Make links (#359). One column, sized for a tablet.
 *
 * The inbox lists enquiries from the website widget, Google Business Profile and Zapier or Make, newest first,
 * and marks a lead whose customer already came in from another source. An admin can create a link for Zapier or
 * Make; its secret is shown once, here, and never again.
 */
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { useBusinessManagerMembership } from "@/hooks/useWorkspaceNavigation";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization } from "@/lib/workspace-company-request";
import {
  bridgeErrorText,
  bridgesQueryKey,
  createLeadBridge,
  getBridges,
  getLeadInbox,
  leadInboxQueryKey,
  leadSourceText,
  removeBridge,
  type CreatedBridge,
  recordLeadDecision,
  type InboxLead,
  type LeadDecision,
} from "@/lib/lead-inbox-api";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { AlertTriangle, Copy, Loader2, Trash2 } from "lucide-react";

function when(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function NotSetUp() {
  return (
    <Alert>
      <AlertTriangle className="h-4 w-4" />
      <AlertTitle>Not switched on yet</AlertTitle>
      <AlertDescription>The lead inbox comes on with connected apps. Ask whoever runs your server to switch connected apps on.</AlertDescription>
    </Alert>
  );
}

function LeadProgression({ lead, actorId }: { lead: InboxLead; actorId: string }) {
  const { toast } = useToast();
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState<{operationId: string; expectedRevision: number; target: LeadDecision; reason: string} | null>(null);
  const labels = { discovered: "New enquiry", qualified: "Qualified", decline: "Declined", escalation: "Referred for human review" };
  const change = useMutation({
    mutationFn: (command: NonNullable<typeof pending>) => recordLeadDecision(lead, actorId, command),
    retry: false,
    onSuccess: async () => {
      setReason(""); setPending(null);
      await queryClient.invalidateQueries({queryKey: [...leadInboxQueryKey, lead.companyId, actorId]});
      try { checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), lead.companyId ?? "", actorId); toast({title: "Decision recorded"}); } catch { /* Old workspace must not display a receipt. */ }
    },
    onError: () => toast({title: "Decision not confirmed", description: "Retry the same decision or reload the enquiry before making a new one.", variant: "destructive"}),
  });
  if (!lead.lifecycleState || !Number.isInteger(lead.lifecycleRevision) || !lead.companyId) return null;
  const state = lead.lifecycleState;
  const terminal = state === "decline" || state === "escalation";
  const submit = (target: LeadDecision) => {
    if (pending || change.isPending || !reason.trim()) return;
    const command = {operationId: crypto.randomUUID(), expectedRevision: lead.lifecycleRevision!, target, reason: reason.trim()};
    setPending(command);
    change.mutate(command);
  };
  return <div className="mt-2 space-y-2 rounded-md border p-3">
    <p className="text-sm font-medium">Lead status: {labels[state]}</p>
    {!terminal && <><Label className="grid gap-1">Decision evidence (required)<Input value={reason} maxLength={1000} onChange={e => setReason(e.target.value)} disabled={!!pending || change.isPending} /></Label>
    <div className="flex flex-wrap gap-2">
      {state === "discovered" && <Button size="sm" variant="outline" disabled={!!pending || change.isPending || !reason.trim()} onClick={() => submit("qualified")}>Qualify</Button>}
      <Button size="sm" variant="outline" disabled={!!pending || change.isPending || !reason.trim()} onClick={() => submit("decline")}>Record decline</Button>
      <Button size="sm" variant="outline" disabled={!!pending || change.isPending || !reason.trim()} onClick={() => submit("escalation")}>Refer for review</Button>
    </div></>}
    {pending && change.isError && <div className="flex gap-2"><Button size="sm" onClick={() => change.mutate(pending)} disabled={change.isPending}>Retry same decision</Button><Button variant="outline" size="sm" onClick={async () => { await queryClient.invalidateQueries({queryKey: [...leadInboxQueryKey, lead.companyId, actorId]}); setPending(null); change.reset(); }}>Reload status</Button></div>}
    <p className="text-xs text-muted-foreground">Internal decision only; not a marketing opt-in, booking or send approval.</p>
  </div>;
}

function LeadsCard({companyId, actorId, leadId}: {companyId: string; actorId: string; leadId?:string}) {
  const leads = useQuery({ queryKey: [...leadInboxQueryKey, companyId, actorId, leadId??"latest"], queryFn: () => getLeadInbox(companyId, actorId,leadId), retry: false, staleTime: 0, gcTime: 0 });
  if (leads.isLoading) return <Skeleton className="h-40 w-full" />;
  if (leads.isError) return leadId?<Alert><AlertTitle>Selected enquiry could not be loaded</AlertTitle><AlertDescription><Button variant="outline" onClick={()=>void leads.refetch()}>Try again</Button></AlertDescription></Alert>:<NotSetUp />;
  const rows = leads.data ?? [];
  return (
    <Card className="p-4 space-y-3" data-testid="card-lead-inbox">
      <h2 className="text-lg font-semibold">{leadId?"Selected enquiry":"Latest enquiries"}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{leadId?"This enquiry is unavailable in the current company.":"No enquiries yet. They appear here as they come in."}</p>
      ) : (
        <ul className="divide-y">
          {rows.map((lead) => (
            <li key={lead.id} className="py-3 space-y-1" data-testid={`row-lead-${lead.id}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{lead.name}</span>
                <Badge variant="secondary">{leadSourceText(lead)}</Badge>
                {lead.customerLeadId ? <Badge variant="outline">Came in before</Badge> : null}
                <span className="ml-auto text-xs text-muted-foreground">{when(lead.receivedAt)}</span>
              </div>
              <div className="text-sm text-muted-foreground">{[lead.email, lead.phone].filter(Boolean).join(" · ")}</div>
              {lead.message ? <p className="text-sm whitespace-pre-wrap">{lead.message}</p> : null}
              <LeadProgression key={actorId + ":" + lead.id + ":" + lead.lifecycleRevision} lead={lead} actorId={actorId} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function NewSecret({ created, onDone }: { created: CreatedBridge; onDone: () => void }) {
  const { toast } = useToast();
  const address = `${window.location.origin}${created.address}`;
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: `${what} copied` });
    } catch {
      toast({ title: "Copy did not work", description: "Select the text and copy it instead.", variant: "destructive" });
    }
  };
  return (
    <Alert data-testid="alert-new-bridge">
      <AlertTitle>Copy these into Zapier or Make now</AlertTitle>
      <AlertDescription className="space-y-3">
        <p>The secret is shown only this once. If you lose it, remove this link and make a new one.</p>
        <div className="space-y-1">
          <Label>Address</Label>
          <div className="flex gap-2">
            <Input readOnly value={address} data-testid="input-bridge-address" />
            <Button type="button" variant="outline" size="icon" onClick={() => copy(address, "Address")} aria-label="Copy address"><Copy className="h-4 w-4" /></Button>
          </div>
        </div>
        <div className="space-y-1">
          <Label>Secret</Label>
          <div className="flex gap-2">
            <Input readOnly value={created.secret} data-testid="input-bridge-secret" />
            <Button type="button" variant="outline" size="icon" onClick={() => copy(created.secret, "Secret")} aria-label="Copy secret"><Copy className="h-4 w-4" /></Button>
          </div>
        </div>
        <Button type="button" onClick={onDone}>I have copied them</Button>
      </AlertDescription>
    </Alert>
  );
}

function BridgesCard() {
  const { toast } = useToast();
  const bridges = useQuery({ queryKey: bridgesQueryKey, queryFn: getBridges, retry: false });
  const [label, setLabel] = useState("");
  const [outboundUrl, setOutboundUrl] = useState("");
  const [created, setCreated] = useState<CreatedBridge | null>(null);

  const create = useMutation({
    mutationFn: () => createLeadBridge({ label, outboundUrl }),
    onSuccess: (result) => {
      setCreated(result);
      setLabel("");
      setOutboundUrl("");
      queryClient.invalidateQueries({ queryKey: bridgesQueryKey });
    },
    onError: (err) => toast({ title: "Link not made", description: bridgeErrorText(err), variant: "destructive" }),
  });
  const remove = useMutation({
    mutationFn: (bridgeId: string) => removeBridge(bridgeId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: bridgesQueryKey });
      toast({ title: "Link removed" });
    },
    onError: (err) => toast({ title: "Link not removed", description: bridgeErrorText(err), variant: "destructive" }),
  });

  if (bridges.isLoading) return <Skeleton className="h-40 w-full" />;
  if (bridges.isError) return null;

  return (
    <Card className="p-4 space-y-4" data-testid="card-bridges">
      <div>
        <h2 className="text-lg font-semibold">Zapier and Make links</h2>
        <p className="text-sm text-muted-foreground">
          A link lets Zapier or Make add enquiries here, for example from hipages or Airtasker emails, and can send each new booking to Zapier or Make. Every request must be signed with the link's secret.
        </p>
      </div>

      {created ? <NewSecret created={created} onDone={() => setCreated(null)} /> : null}

      {(bridges.data ?? []).length > 0 ? (
        <ul className="divide-y">
          {(bridges.data ?? []).map((bridge) => (
            <li key={bridge.bridgeId} className="py-2 flex items-center gap-2" data-testid={`row-bridge-${bridge.bridgeId}`}>
              <div className="flex-1 min-w-0">
                <div className="font-medium truncate">{bridge.label}</div>
                <div className="text-xs text-muted-foreground">
                  {bridgeEventsText(bridge.outboundEvents)}
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove ${bridge.label}`}
                disabled={remove.isPending}
                onClick={() => {
                  if (window.confirm(`Remove "${bridge.label}"? Zapier or Make will stop working with it straight away.`)) remove.mutate(bridge.bridgeId);
                }}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <div className="space-y-1">
          <Label htmlFor="bridge-label">Name</Label>
          <Input id="bridge-label" value={label} maxLength={80} placeholder="Zapier, hipages emails" onChange={(e) => setLabel(e.target.value)} data-testid="input-bridge-label" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="bridge-outbound">Send new bookings to (optional)</Label>
          <Input id="bridge-outbound" value={outboundUrl} placeholder="https://hooks.zapier.com/..." onChange={(e) => setOutboundUrl(e.target.value)} data-testid="input-bridge-outbound" />
        </div>
        <Button type="submit" disabled={create.isPending || label.trim().length === 0} data-testid="button-create-bridge">
          {create.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
          Make a link
        </Button>
      </form>
    </Card>
  );
}

function bridgeEventsText(events: string[]): string {
  const sent = [events.includes("booking.created") ? "new bookings" : null, events.includes("message.received") ? "new messages" : null].filter(Boolean);
  return sent.length ? `Adds enquiries and sends ${sent.join(" and ")}` : "Adds enquiries";
}

export default function LeadInboxPage({selection}:{selection?:{leadId:string;companyId:string;actorId:string};params?:unknown}={}) {
  const {membership,retry}=useBusinessManagerMembership();
  if(membership.state==="loading")return <Skeleton className="h-40 w-full" />;
  if(membership.state==="unavailable")return <Alert><AlertTitle>Company membership unavailable</AlertTitle><AlertDescription><Button variant="outline" onClick={()=>void retry()}>Try again</Button></AlertDescription></Alert>;
  if(membership.state==="denied")return <Alert><AlertTitle>Company administrator required</AlertTitle><AlertDescription>Select an active company you manage.</AlertDescription></Alert>;
  if(membership.state!=="ready"||(selection&&(selection.companyId!==membership.companyId||selection.actorId!==membership.actorId)))return <Alert><AlertTitle>Session changed</AlertTitle><AlertDescription>Return to Contacts and select the enquiry again.</AlertDescription></Alert>;
  const {companyId,actorId}=membership;
  return (
    <div className="max-w-2xl mx-auto p-4 space-y-4" data-testid="page-lead-inbox">
      <div>
        <h1 className="text-2xl font-semibold">Lead inbox</h1>
        <p className="text-sm text-muted-foreground">{selection?"Review this exact enquiry.":"Latest 100 enquiries, whichever way they came in. Find older enquiries in Contacts → Leads."}</p>
      </div>
      <LeadsCard key={companyId + ":" + actorId + ":" + (selection?.leadId??"latest")} companyId={companyId} actorId={actorId} leadId={selection?.leadId} />
      {!selection&&<BridgesCard />}
    </div>
  );
}
