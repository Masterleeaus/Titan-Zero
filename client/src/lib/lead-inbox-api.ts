/**
 * Typed helpers for the lead inbox and the Zapier and Make links (#358, #359).
 *
 * Server contract (server/connectors/bridge/routes.ts), admin only, on when connected apps are switched on:
 *   GET    /api/connectors/lead-inbox            -> { leads }
 *   GET    /api/connectors/bridges               -> { bridges } (never the secret)
 *   POST   /api/connectors/bridges               -> { bridge, secret, address } (the secret is shown once)
 *   DELETE /api/connectors/bridges/:bridgeId     -> 204
 */
import { ApiError, apiRequest } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization } from "@/lib/workspace-company-request";

export type LeadLifecycleState = 'discovered' | 'qualified' | 'decline' | 'escalation';
export type LeadDecision = Exclude<LeadLifecycleState, 'discovered'>;
export interface InboxLead {
  id: string;
  companyId?: string;
  lifecycleState?: LeadLifecycleState;
  lifecycleRevision?: number;
  source: "web_form" | "widget" | "google_business_profile" | "bridge";
  origin?: string;
  name: string;
  email?: string;
  phone?: string;
  message: string;
  receivedAt: string;
  customerLeadId: string | null;
}

export interface BridgeSummary {
  bridgeId: string;
  label: string;
  connectorId: string;
  allowedActions: string[];
  outboundUrl: string | null;
  outboundEvents: string[];
  createdAt: string;
}

export interface CreatedBridge {
  bridge: BridgeSummary;
  secret: string;
  address: string;
}

export const leadInboxQueryKey = ["/api/connectors/lead-inbox"] as const;
export const bridgesQueryKey = ["/api/connectors/bridges"] as const;

const LEAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function checkedLeadInboxRows(value:unknown,companyId?:string,leadId?:string):InboxLead[] {
  if(!Array.isArray(value)||value.some(row=>!row||typeof row!=="object"||(companyId&&row.companyId!==companyId))||
    (leadId!==undefined&&(value.length>1||value.some(row=>row.id!==leadId))))throw new Error("Company or enquiry changed. Reload the lead inbox.");
  return value;
}
export async function getLeadInbox(companyId?: string, actorId?: string, leadId?:string): Promise<InboxLead[]> {
  if(leadId!==undefined&&(!companyId||!actorId||!LEAD_ID.test(leadId)))throw new Error("Select the enquiry again.");
  const query=new URLSearchParams({limit:"100",...(leadId!==undefined?{lead_id:leadId}: {})});
  const res = await apiRequest("GET", "/api/connectors/lead-inbox?"+query, undefined, companyId ? { expectedCompanyId: companyId, expectedActorId: actorId } : undefined);
  const body:unknown=await res.json();
  if (companyId && actorId) checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), companyId, actorId);
  return checkedLeadInboxRows((body as {leads?:unknown}|null)?.leads,companyId,leadId);
}

export async function recordLeadDecision(lead: InboxLead, actorId: string, input: {operationId: string; expectedRevision: number; target: LeadDecision; reason: string}): Promise<void> {
  if (!lead.companyId || !lead.id || !Number.isInteger(lead.lifecycleRevision) || lead.lifecycleRevision !== input.expectedRevision) throw new Error("Reload the lead first.");
  checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), lead.companyId, actorId);
  await apiRequest("POST", "/api/connectors/lead-inbox/" + encodeURIComponent(lead.id) + "/transition", input, { expectedCompanyId: lead.companyId, expectedActorId: actorId });
  checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), lead.companyId, actorId);
}

export async function getBridges(): Promise<BridgeSummary[]> {
  const res = await apiRequest("GET", "/api/connectors/bridges");
  return ((await res.json()) as { bridges: BridgeSummary[] }).bridges;
}

/** A link that can create leads, and optionally receives each new booking at an https address. */
export async function createLeadBridge(input: { label: string; outboundUrl: string }): Promise<CreatedBridge> {
  const outboundUrl = input.outboundUrl.trim();
  const res = await apiRequest("POST", "/api/connectors/bridges", {
    label: input.label.trim(),
    connectorId: "supercharged",
    allowedActions: ["lead.create"],
    ...(outboundUrl ? { outboundUrl, outboundEvents: ["booking.created", "message.received"] } : {}),
  });
  return (await res.json()) as CreatedBridge;
}

export async function removeBridge(bridgeId: string): Promise<void> {
  await apiRequest("DELETE", `/api/connectors/bridges/${encodeURIComponent(bridgeId)}`);
}

const SOURCE_LABEL: Record<InboxLead["source"], string> = {
  web_form: "Website form",
  widget: "Website widget",
  google_business_profile: "Google Business Profile",
  bridge: "Zapier or Make",
};

const ORIGIN_LABEL: Record<string, string> = {
  website: "Website",
  hipages: "hipages",
  oneflare: "Oneflare",
  airtasker: "Airtasker",
  google: "Google",
  facebook: "Facebook",
  instagram: "Instagram",
  referral: "Referral",
  other: "Other",
};

/** "Zapier or Make, from hipages" style label for where a lead came from. */
export function leadSourceText(lead: Pick<InboxLead, "source" | "origin">): string {
  const source = SOURCE_LABEL[lead.source] ?? lead.source;
  const origin = lead.origin ? ORIGIN_LABEL[lead.origin] ?? lead.origin : null;
  return origin && origin !== "Website" ? `${source}, from ${origin}` : source;
}

/** The server's list of problems in plain words, never a raw code. */
export function bridgeErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    const data = (err.data ?? {}) as { error?: unknown; errors?: unknown };
    if (data.error === "bridge_limit_reached") return "You already have the most links allowed (20). Remove one first.";
    if (Array.isArray(data.errors)) {
      const messages = data.errors
        .map((e) => (e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string" ? (e as { message: string }).message : null))
        .filter((m): m is string => m !== null);
      if (messages.length > 0) return messages.join(". ");
    }
  }
  return "Something went wrong. Please try again.";
}
