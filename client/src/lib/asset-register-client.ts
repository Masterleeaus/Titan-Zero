// #1153/#1154: client for the native asset register and vehicle fleet logs (migration 0082).
// The server remains the authority: every response is checked against the signed-in company.
import { z } from "zod";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization, workspaceActorId } from "@/lib/workspace-company-request";
import { apiRequest } from "@/lib/queryClient";
import { assetPath, confirmsRegistration, confirmsFleetRecord, confirmsConditionChange, ASSET_PAGE_SIZE, type RegistrationAttempt, type FuelAttempt, type ServiceAttempt } from "@/lib/asset-entry";
export { assetPath, litresToMl, odometer, serviceTypeKey, prepareRegistration, prepareFuel, prepareService, latestRequests, assetPaging, ASSET_PAGE_SIZE, attemptKey, readAttempt, writeAttempt, clearAttempt, runAttemptSave, runAttemptDiscard, type AttemptKind, type AttemptLock, type RegistrationAttempt, type FuelAttempt, type ServiceAttempt } from "@/lib/asset-entry";

export type AssetScope = { companyId: string; actorId: string };
export const ASSET_TYPES = ["equipment", "vehicle", "tool", "ppe_reusable", "container", "other"] as const;
export const ASSET_LIFECYCLE_STATES = ["registered","available","assigned","in_service","maintenance_due","under_maintenance","damaged","lost","retired"] as const;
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
  lifecycleState: z.enum(ASSET_LIFECYCLE_STATES),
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

export async function listAssets(s: AssetScope, assetType: string | null, offset: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) throw new Error("Invalid asset page.");
  const query = new URLSearchParams({ limit: String(ASSET_PAGE_SIZE), offset: String(offset) });
  if (assetType) query.set("assetType", assetType);
  const rows = (await request(s, "GET", "?" + query, z.array(assetSchema).max(ASSET_PAGE_SIZE))).map((row) => owned(s, row));
  if (new Set(rows.map(row => row.id.toLowerCase())).size !== rows.length || rows.some(row => assetType !== null && row.assetType !== assetType)) throw new Error("Asset list did not match this request. Refresh the list.");
  return rows;
}
export async function registerAsset(s: AssetScope, attempt: RegistrationAttempt) {
  const saved = owned(s, await request(s, "POST", "", assetSchema, attempt));
  if (!confirmsRegistration(saved, attempt)) throw new Error("The saved asset did not match this request. Refresh the list before trying again.");
  return saved;
}
export async function changeCondition(s: AssetScope, asset: Asset, conditionState: string) {
  owned(s, asset);
  const saved = owned(s, await request(s, "PATCH", assetPath(asset.id, "/condition"), assetSchema, { expectedVersion: asset.version, conditionState }));
  if (!confirmsConditionChange(saved, asset, conditionState)) throw new Error("The saved condition did not match this request. Refresh the list before trying again.");
  return saved;
}
export async function readFleet(s: AssetScope, assetId: string, asOf: string) {
  const data = await request(s, "GET", assetPath(assetId, "/fleet?" + new URLSearchParams({ asOf })), fleetSchema);
  if (data.asset.id !== assetId || data.asOf !== asOf) throw new Error("Vehicle changed; reload the workspace.");
  owned(s, data.asset);
  return data;
}
const fleetReceipt = z.object({ id: z.string().uuid(), companyId: z.string().uuid(), assetId: z.string().uuid() }).passthrough();
export async function recordFuel(s: AssetScope, assetId: string, attempt: FuelAttempt) {
  const saved = owned(s, await request(s, "POST", assetPath(assetId, "/fleet/fuel"), fleetReceipt, attempt));
  if (!confirmsFleetRecord(saved, assetId, attempt)) throw new Error("The saved fuel record did not match this request. Refresh before trying again.");
  return saved;
}
export async function recordService(s: AssetScope, assetId: string, attempt: ServiceAttempt) {
  const saved = owned(s, await request(s, "POST", assetPath(assetId, "/fleet/service"), fleetReceipt, attempt));
  if (!confirmsFleetRecord(saved, assetId, attempt)) throw new Error("The saved service record did not match this request. Refresh before trying again.");
  return saved;
}
