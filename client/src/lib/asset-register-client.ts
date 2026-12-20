// #1153/#1154: client for the native asset register and vehicle fleet logs (migration 0082).
// The server remains the authority: every response is checked against the signed-in company.
import { z } from "zod";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization, workspaceActorId } from "@/lib/workspace-company-request";
import { apiRequest } from "@/lib/queryClient";
import { assetPath } from "@/lib/asset-entry";
export { assetPath, litresToMl, odometer, serviceTypeKey } from "@/lib/asset-entry";

export type AssetScope = { companyId: string; actorId: string };
export const ASSET_TYPES = ["equipment", "vehicle", "tool", "ppe_reusable", "container", "other"] as const;
export const ASSET_CONDITIONS = ["unknown", "new", "good", "fair", "poor", "damaged", "unserviceable"] as const;
export const ASSET_TYPE_LABELS: Record<(typeof ASSET_TYPES)[number], string> = {
  equipment: "Equipment", vehicle: "Vehicle", tool: "Tool", ppe_reusable: "Reusable PPE", container: "Container", other: "Other",
};

export function assetScope(): AssetScope | null {
  try {
    const header = AuthStorage.getAuthHeader();
    if (!header || AuthStorage.isSessionTimedOut()) return null;
    const claims = JSON.parse(atob(header.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (typeof claims.companyId !== "string") return null;
    return { companyId: claims.companyId, actorId: workspaceActorId(header, claims.companyId) };
  } catch {
    return null;
  }
}

export const assetSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  assetType: z.enum(ASSET_TYPES),
  name: z.string().min(1).max(200),
  serialNumber: z.string().max(128).nullable(),
  conditionState: z.enum(ASSET_CONDITIONS),
  lifecycleState: z.string().min(1).max(40),
  version: z.number().int().positive(),
}).passthrough();
export type Asset = z.infer<typeof assetSchema>;

const due = z.object({ serviceType: z.string(), status: z.string(), dueOdometerKm: z.number().nullable(), dueDate: z.string().nullable(), kmRemaining: z.number().nullable(), daysRemaining: z.number().nullable() }).passthrough();
const renewal = z.object({ renewalType: z.string(), dueOn: z.string(), status: z.string(), daysRemaining: z.number().nullable() }).passthrough();
export const fleetSchema = z.object({
  asset: z.object({ id: z.string().uuid(), companyId: z.string().uuid(), name: z.string() }).passthrough(),
  asOf: z.string(),
  currentOdometerKm: z.number().nullable(),
  fuel: z.object({ rolling: z.object({ distanceKm: z.number(), fuelMl: z.number(), kmPerLitre: z.number(), litresPer100Km: z.number() }).nullable() }).passthrough(),
  serviceDues: z.array(due).max(100),
  renewalDues: z.array(renewal).max(100),
}).passthrough();
export type FleetOverview = z.infer<typeof fleetSchema>;

const prefix = "/api/desk/business/assets";
function authorize(s: AssetScope) { checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), s.companyId, s.actorId); }
async function request<T>(s: AssetScope, method: "GET" | "POST" | "PATCH", path: string, schema: z.ZodType<T>, body?: unknown): Promise<T> {
  authorize(s);
  const response = await apiRequest(method, prefix + path, body, { expectedCompanyId: s.companyId, expectedActorId: s.actorId });
  const data = schema.parse((await response.json()).data);
  authorize(s);
  return data;
}
function owned<T extends { companyId: string }>(s: AssetScope, row: T): T {
  if (row.companyId !== s.companyId) throw new Error("Asset company changed; reload the workspace.");
  return row;
}

export async function listAssets(s: AssetScope, assetType: string | null) {
  const query = new URLSearchParams({ limit: "100" });
  if (assetType) query.set("assetType", assetType);
  return (await request(s, "GET", "?" + query, z.array(assetSchema).max(100))).map((row) => owned(s, row));
}
export async function registerAsset(s: AssetScope, input: { assetType: string; name: string; serialNumber: string | null; conditionState: string }) {
  const body = { assetId: crypto.randomUUID(), assetType: input.assetType, name: input.name.trim(), serialNumber: input.serialNumber?.trim() || null, conditionState: input.conditionState };
  return owned(s, await request(s, "POST", "", assetSchema, body));
}
export async function changeCondition(s: AssetScope, asset: Asset, conditionState: string) {
  return owned(s, await request(s, "PATCH", assetPath(asset.id, "/condition"), assetSchema, { expectedVersion: asset.version, conditionState }));
}
export async function readFleet(s: AssetScope, assetId: string, asOf: string) {
  const data = await request(s, "GET", assetPath(assetId, "/fleet?" + new URLSearchParams({ asOf })), fleetSchema);
  if (data.asset.id !== assetId) throw new Error("Vehicle changed; reload the workspace.");
  owned(s, data.asset);
  return data;
}
export async function recordFuel(s: AssetScope, assetId: string, input: { filledAt: string; odometerKm: number | null; fuelMl: number; isFullTank: boolean }) {
  return request(s, "POST", assetPath(assetId, "/fleet/fuel"), z.object({ id: z.string().uuid() }).passthrough(), { id: crypto.randomUUID(), ...input, odometerSuspect: false });
}
export async function recordService(s: AssetScope, assetId: string, input: { servicedOn: string; serviceType: string; odometerKm: number | null }) {
  return request(s, "POST", assetPath(assetId, "/fleet/service"), z.object({ id: z.string().uuid() }).passthrough(), { id: crypto.randomUUID(), ...input, odometerSuspect: false });
}
