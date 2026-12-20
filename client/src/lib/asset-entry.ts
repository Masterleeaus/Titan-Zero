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
