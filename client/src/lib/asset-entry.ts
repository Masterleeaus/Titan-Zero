// #1153/#1154: pure input helpers for the assets workspace (no imports, so tests load them directly).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function assetPath(id: string, suffix = "") {
  if (!UUID.test(id)) throw new Error("Invalid asset identifier.");
  return "/" + id + suffix;
}
/** Litres as typed by staff, to whole millilitres; null when not a positive amount up to 1000 L. */
export function litresToMl(value: string): number | null {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 1000) return null;
  return Math.round(n * 1000);
}
/** Optional whole kilometres; undefined when the text is not a valid reading. */
export function odometer(value: string): number | null | undefined {
  if (!value.trim()) return null;
  const n = Number(value);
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
  return !!saved && saved.id === id && (assetId === undefined || saved.assetId === undefined || saved.assetId === assetId);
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
