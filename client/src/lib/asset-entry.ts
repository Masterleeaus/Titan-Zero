// #1153/#1154: pure input helpers and validated extension journals.
import { validExtensionAttempt } from "./asset-extension-contract.ts";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function assetPath(id: string, suffix = "") {
  if (!UUID.test(id)) throw new Error("Invalid asset identifier.");
  return "/" + id + suffix;
}
/** Litres as typed by staff, to whole millilitres; null when not a positive amount up to 1000 L. */
export function litresToMl(value: string): number | null {
  const text = value.trim();
  if (!/^(?:[0-9]+(?:\.[0-9]{1,3})?|\.[0-9]{1,3})$/.test(text)) return null;
  const n = Number(text), ml = Math.round(n * 1000);
  return Number.isSafeInteger(ml) && ml >= 1 && ml <= 1000000 ? ml : null;
}
/** Optional whole kilometres; undefined when the text is not a valid reading. */
export function odometer(value: string): number | null | undefined {
  if (!value.trim()) return null;
  const text = value.trim();
  if (!/^[0-9]+$/.test(text)) return undefined;
  const n = Number(text);
  return Number.isSafeInteger(n) && n >= 0 && n <= 10000000 ? n : undefined;
}
/** Service type key the API accepts, from a label such as "Oil change". */
export function serviceTypeKey(label: string): string | null {
  const key = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64);
  return /^[a-z][a-z0-9_]{0,63}$/.test(key) ? key : null;
}

// A save that failed or lost its response may still have committed. Each attempt keeps one immutable id and
// body, so a retry sends exactly the same record and the server's exact-key replay returns it, never a second one.
export type RegistrationAttempt = { assetId: string; assetType: string; name: string; serialNumber: string | null; conditionState: string };
export function prepareRegistration(input: { assetType: string; name: string; serialNumber: string | null; conditionState: string }, newId: () => string): RegistrationAttempt {
  return Object.freeze({ assetId: newId(), assetType: input.assetType, name: input.name.trim(), serialNumber: input.serialNumber?.trim() || null, conditionState: input.conditionState });
}
export type FuelAttempt = { id: string; filledAt: string; odometerKm: number | null; fuelMl: number; isFullTank: boolean; odometerSuspect: false };
export function prepareFuel(input: { odometerKm: number | null; fuelMl: number; isFullTank: boolean }, now: Date, newId: () => string): FuelAttempt {
  return Object.freeze({ id: newId(), filledAt: now.toISOString(), odometerKm: input.odometerKm, fuelMl: input.fuelMl, isFullTank: input.isFullTank, odometerSuspect: false as const });
}
export type ServiceAttempt = { id: string; servicedOn: string; serviceType: string; odometerKm: number | null; odometerSuspect: false };
export function prepareService(input: { servicedOn: string; serviceType: string; odometerKm: number | null }, newId: () => string): ServiceAttempt {
  return Object.freeze({ id: newId(), servicedOn: input.servicedOn, serviceType: input.serviceType, odometerKm: input.odometerKm, odometerSuspect: false as const });
}
/** The saved record must be the one this attempt sent; anything else is not a confirmed save. */
export function confirmsAttempt(saved: { id?: unknown; assetId?: unknown } | null | undefined, id: string, assetId?: string): boolean {
  return !!saved && saved.id === id && (assetId === undefined || saved.assetId === assetId);
}

/** Mutation receipts must confirm the immutable submitted fields, not merely an identifier. */
type ReceiptView = Record<string, unknown>;
const exactFields = (row: ReceiptView, fields: ReceiptView) =>
  Object.entries(fields).every(([key, value]) => Object.hasOwn(row, key) && row[key] === value);
function conditionLifecycle(condition: string, fallback: unknown): unknown {
  if (condition === "damaged") return "damaged";
  if (condition === "unserviceable") return "under_maintenance";
  return fallback;
}
export function confirmsRegistration(saved: ReceiptView, attempt: RegistrationAttempt): boolean {
  const { assetId, ...fields } = attempt;
  const lifecycleState = conditionLifecycle(fields.conditionState, "registered");
  return exactFields(saved, { id: assetId, ...fields, version: 1, lifecycleState });
}
export function confirmsFleetRecord(saved: ReceiptView, assetId: string, attempt: FuelAttempt | ServiceAttempt): boolean {
  return exactFields(saved, { ...attempt, assetId });
}
export function confirmsConditionChange(saved: ReceiptView, previous: ReceiptView, conditionState: string): boolean {
  if (["retired","lost","assigned","in_service"].includes(String(previous.lifecycleState)) ||
      typeof previous.version !== "number" || !Number.isSafeInteger(previous.version) ||
      previous.version < 1 || previous.version > 2147483646) return false;
  const lifecycleState = conditionLifecycle(conditionState, previous.lifecycleState);
  const unchanged = conditionState === previous.conditionState && lifecycleState === previous.lifecycleState;
  return exactFields(saved, { id: previous.id, companyId: previous.companyId, assetType: previous.assetType,
    name: previous.name, serialNumber: previous.serialNumber, conditionState, lifecycleState,
    version: previous.version + (unchanged ? 0 : 1) });
}

/** Latest-request guard: a response is applied only if no newer request started after it. */
export function latestRequests() {
  let current = 0;
  return { begin: () => ++current, isCurrent: (n: number) => n === current };
}

export const ASSET_PAGE_SIZE = 100;
/** Paging for the register: the server returns at most one page, so a full page means there may be more. */
export function assetPaging(offset: number, rowsOnPage: number) {
  return { from: rowsOnPage ? offset + 1 : 0, to: offset + rowsOnPage, hasPrevious: offset > 0, hasNext: rowsOnPage === ASSET_PAGE_SIZE, previous: Math.max(0, offset - ASSET_PAGE_SIZE), next: offset + ASSET_PAGE_SIZE };
}

// Unconfirmed attempts outlive the row or form that made them (hide/show, filter or page change, leaving the page),
// so re-entering can only retry the same record. Scoped to company, actor, action and asset.
type AttemptStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type AttemptKind = "register" | "fuel" | "service" | "custody" | "maintenance";
export function attemptKey(companyId: string, actorId: string, kind: AttemptKind, assetId?: string): string {
  if (!UUID.test(companyId) || typeof actorId !== "string" || !actorId || actorId.length > 255 || (assetId !== undefined && !UUID.test(assetId))) throw new Error("Invalid asset attempt scope.");
  return ["asset-attempt", "v1", companyId.toLowerCase(), actorId, kind, assetId?.toLowerCase() ?? "-"].join(":");
}
const str = (v: unknown, max: number) => typeof v === "string" && v.length > 0 && v.length <= max;
const km = (v: unknown) => v === null || (Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= 10000000);
const exactKeys = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
export function validAttempt(kind: AttemptKind, v: unknown): boolean {
  if (kind === "custody" || kind === "maintenance") return validExtensionAttempt(kind, v);
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const a = v as Record<string, unknown>;
  if (kind === "register") return exactKeys(a, ["assetId", "assetType", "name", "serialNumber", "conditionState"]) && UUID.test(String(a.assetId)) && str(a.assetType, 40) && str(a.name, 200) && (a.serialNumber === null || str(a.serialNumber, 128)) && str(a.conditionState, 40);
  if (kind === "fuel") return exactKeys(a, ["id", "filledAt", "odometerKm", "fuelMl", "isFullTank", "odometerSuspect"]) && UUID.test(String(a.id)) && str(a.filledAt, 24) && Number.isFinite(Date.parse(String(a.filledAt))) && km(a.odometerKm) && Number.isSafeInteger(a.fuelMl) && (a.fuelMl as number) >= 1 && (a.fuelMl as number) <= 1000000 && typeof a.isFullTank === "boolean" && a.odometerSuspect === false;
  return exactKeys(a, ["id", "servicedOn", "serviceType", "odometerKm", "odometerSuspect"]) && UUID.test(String(a.id)) && /^\d{4}-\d{2}-\d{2}$/.test(String(a.servicedOn)) && /^[a-z][a-z0-9_]{0,63}$/.test(String(a.serviceType)) && km(a.odometerKm) && a.odometerSuspect === false;
}
/** A stored attempt that cannot be read or fails its shape check is reported, never silently replaced by a new one. */
export function readAttempt<A>(store: AttemptStore, key: string, kind: AttemptKind): { attempt: A | null; unreadable: boolean } {
  const raw = store.getItem(key);
  if (raw === null) return { attempt: null, unreadable: false };
  try { const v = JSON.parse(raw); return validAttempt(kind, v) ? { attempt: Object.freeze(v) as A, unreadable: false } : { attempt: null, unreadable: true }; }
  catch { return { attempt: null, unreadable: true }; }
}
export function writeAttempt(store: AttemptStore, key: string, attempt: unknown): void { store.setItem(key, JSON.stringify(attempt)); }
export function clearAttempt(store: AttemptStore, key: string): void { store.removeItem(key); }

// Cross-tab coordination. Every save and discard runs under an exclusive Web Lock for its journal key, re-reads
// the journal inside the lock, never overwrites a different attempt, and only removes the exact entry it owns.
// Without Web Locks nothing is sent. Transport success and journal cleanup are reported separately.
export type AttemptLock = <T>(key: string, work: () => Promise<T>) => Promise<T | null>;
// `raw` is the journal entry this tab last observed (null when none); a discard is bound to that exact text.
export type SaveOutcome<A> =
  | { status: "saved"; pending: null; raw: null }
  | { status: "saved_cleanup_failed"; pending: A; raw: string }
  | { status: "failed"; pending: A; raw: string; error: unknown }
  | { status: "conflict"; pending: A | null; raw: string | null }
  | { status: "busy" | "unavailable" | "storage_failed"; pending: A | null; raw?: undefined };
export async function runAttemptSave<A>(o: { store: AttemptStore; key: string; kind: AttemptKind; attempt: A; send: (a: A) => Promise<unknown>; lock: AttemptLock | null }): Promise<SaveOutcome<A>> {
  if (!o.lock) return { status: "unavailable", pending: null };
  const own = JSON.stringify(o.attempt);
  const result = await o.lock(o.key, async (): Promise<SaveOutcome<A>> => {
    let raw: string | null;
    try { raw = o.store.getItem(o.key); } catch { return { status: "storage_failed", pending: null }; }
    if (raw !== null && raw !== own) return { status: "conflict", pending: readAttempt<A>(o.store, o.key, o.kind).attempt, raw };
    if (raw === null) { try { writeAttempt(o.store, o.key, o.attempt); } catch { return { status: "storage_failed", pending: null }; } }
    try { await o.send(o.attempt); } catch (error) { return { status: "failed", pending: o.attempt, raw: own, error }; }
    try { if (o.store.getItem(o.key) === own) clearAttempt(o.store, o.key); } catch { return { status: "saved_cleanup_failed", pending: o.attempt, raw: own }; }
    return { status: "saved", pending: null, raw: null };
  });
  return result ?? { status: "busy", pending: o.attempt };
}
export type DiscardOutcome<A> = { status: "discarded"; pending: null; raw: null } | { status: "changed"; pending: A | null; raw: string | null } | { status: "busy" | "unavailable" | "storage_failed"; pending: A | null; raw?: undefined };
/** Removes the journal entry only if it is still exactly the text this tab observed (`observedRaw`), including a
 * malformed entry. A newer entry written by another tab is never removed; it is returned for this tab to show. */
export async function runAttemptDiscard<A>(o: { store: AttemptStore; key: string; kind: AttemptKind; observedRaw: string | null; shown: A | null; lock: AttemptLock | null }): Promise<DiscardOutcome<A>> {
  if (!o.lock) return { status: "unavailable", pending: o.shown };
  const result = await o.lock(o.key, async (): Promise<DiscardOutcome<A>> => {
    let raw: string | null;
    try { raw = o.store.getItem(o.key); } catch { return { status: "storage_failed", pending: o.shown }; }
    if (raw !== o.observedRaw) return { status: "changed", pending: raw === null ? null : readAttempt<A>(o.store, o.key, o.kind).attempt, raw };
    try { if (raw !== null) clearAttempt(o.store, o.key); } catch { return { status: "storage_failed", pending: o.shown }; }
    return { status: "discarded", pending: null, raw: null };
  });
  return result ?? { status: "busy", pending: o.shown };
}
