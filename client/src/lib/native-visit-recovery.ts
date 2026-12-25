export type NativeVisitScope = { companyId: string; actorId: string };
export type NativeVisitMarker = { version: 1; jobId: string; key: string; digest: string };
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type NativeVisitLocks = { request<T>(name: string, callback: () => T | Promise<T>): Promise<T> };
function availableLocks(locks?: NativeVisitLocks): NativeVisitLocks {
  const authority = locks ?? (typeof navigator !== "undefined" ? navigator.locks : undefined);
  if (!authority || typeof authority.request !== "function") throw Error("This browser cannot safely store visit recovery. No visit was sent.");
  return authority;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function slot(s: NativeVisitScope) {
  if (!uuid.test(s.companyId) || !s.actorId || s.actorId.length > 255) throw Error("Visit recovery scope unavailable.");
  return "titan.native-visit.v1:" + JSON.stringify([s.companyId, s.actorId]);
}
export function readNativeVisitMarker(storage: Store, s: NativeVisitScope): NativeVisitMarker | null {
  const raw = storage.getItem(slot(s));
  if (raw === null) return null;
  let x: unknown;
  try { x = JSON.parse(raw); } catch { throw Error("Stored visit recovery is invalid. Do not create another visit; seek support."); }
  if (!x || Array.isArray(x) || typeof x !== "object" || Object.keys(x).sort().join(",") !== "digest,jobId,key,version") throw Error("Stored visit recovery is invalid. Do not create another visit; seek support.");
  const marker = x as Partial<NativeVisitMarker>;
  if (marker.version !== 1 || typeof marker.jobId !== "string" || !uuid.test(marker.jobId) || typeof marker.key !== "string" || !uuid.test(marker.key) || typeof marker.digest !== "string" || !/^[0-9a-f]{64}$/.test(marker.digest)) throw Error("Stored visit recovery is invalid. Do not create another visit; seek support.");
  return marker as NativeVisitMarker;
}
async function digestInterval(start: string, end: string) {
  const a = new Date(start), b = new Date(end);
  if (!Number.isFinite(+a) || !Number.isFinite(+b) || b <= a) throw Error("Invalid schedule.");
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([a.toISOString(), b.toISOString()])));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join("");
}
export function sameNativeVisitMarker(a: NativeVisitMarker | null, b: NativeVisitMarker | null): boolean {
  return a !== null && b !== null && a.version === b.version && a.jobId === b.jobId && a.key === b.key && a.digest === b.digest;
}
export async function prepareNativeVisit(storage: Store, s: NativeVisitScope, jobId: string, body: { start: string; end: string }, expected: NativeVisitMarker | null, locks?: NativeVisitLocks): Promise<NativeVisitMarker> {
  if (!uuid.test(jobId)) throw Error("Invalid job reference.");
  const digest = await digestInterval(body.start, body.end);
  // Serialize the local read/claim/write across tabs on this origin. Different
  // deliberate operations only get different keys after confirmed completion.
  return availableLocks(locks).request(slot(s), () => {
    const existing = readNativeVisitMarker(storage, s);
    // An exact retry observed before waiting for the lock must never silently
    // become a fresh operation if another tab has just confirmed it.
    if (expected && !sameNativeVisitMarker(existing, expected)) throw Error("The original visit recovery has changed. Review the confirmed records before starting a fresh request.");
    if (existing) {
      if (existing.jobId !== jobId || existing.digest !== digest) throw Error("Enter the original visit times to retry the unresolved request.");
      return existing;
    }
    const marker: NativeVisitMarker = { version: 1, jobId, key: crypto.randomUUID(), digest };
    storage.setItem(slot(s), JSON.stringify(marker));
    if (!sameNativeVisitMarker(readNativeVisitMarker(storage, s), marker)) throw Error("Visit recovery could not be stored. No visit was sent.");
    return marker;
  });
}
export async function confirmNativeVisit(storage: Store, s: NativeVisitScope, marker: NativeVisitMarker, locks?: NativeVisitLocks): Promise<void> {
  await availableLocks(locks).request(slot(s), () => {
    if (!sameNativeVisitMarker(readNativeVisitMarker(storage, s), marker)) throw Error("Visit receipt verified but local recovery changed. Reconcile before another visit.");
    storage.removeItem(slot(s));
    if (readNativeVisitMarker(storage, s) !== null) throw Error("Visit receipt verified but recovery could not clear.");
  });
}
