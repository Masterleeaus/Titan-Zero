/**
 * Pure fact precedence for #736. The caller MUST construct candidates from
 * verified actor-scoped server projections; this function grants no authority.
 * It does not compute, fetch, invoke a model, persist, or dispatch.
 */
export type FactValue = string | number | boolean;
export type FactSource = "explicit" | "canonical" | "default" | "computation";
export interface FactScope {
  readonly companyId: string;
  readonly actorId: string;
  readonly field: string;
  readonly nowMs: number;
  /** Set for consequential facts (e.g. consent, tax registration). */
  readonly verifiedOnly: boolean;
}
export interface FactCandidate {
  readonly companyId: string;
  readonly actorId: string;
  readonly field: string;
  readonly evidenceId: string;
  readonly revision: string;
  readonly source: FactSource;
  readonly value: FactValue;
  /** Confirmed input, authorized projection, approved default or verified computation. */
  readonly verified: boolean;
  readonly observedAt: number;
  readonly expiresAt: number;
}
export type FactResolution =
  | { readonly kind: "known" | "suggested"; readonly value: FactValue; readonly source: FactSource; readonly evidenceId: string; readonly revision: string; readonly expiresAt: number }
  | { readonly kind: "unknown"; readonly reason: "invalid" | "missing" | "conflict" };

const order: readonly FactSource[] = ["explicit", "canonical", "default", "computation"];
const boundedId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const instant = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
function validValue(value: unknown): value is FactValue {
  return typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)) ||
    (typeof value === "string" && value.length <= 2048 && value.trim().length > 0);
}
function validCandidate(candidate: FactCandidate, scope: FactScope): boolean {
  return !!candidate && candidate.companyId === scope.companyId && candidate.actorId === scope.actorId &&
    candidate.field === scope.field && boundedId(candidate.evidenceId) && boundedId(candidate.revision) &&
    order.includes(candidate.source) && validValue(candidate.value) && typeof candidate.verified === "boolean" &&
    instant(candidate.observedAt) && instant(candidate.expiresAt) && candidate.expiresAt > candidate.observedAt;
}
// Preserve the same closed data boundary as the native request contract. Snapshot
// descriptors, not property reads: inherited fields and getters are not evidence.
const candidateKeys = ["companyId", "actorId", "field", "evidenceId", "revision", "source", "value", "verified", "observedAt", "expiresAt"] as const;
export function snapshotFactCandidates(input: unknown): readonly FactCandidate[] | null {
  try {
    if (!Array.isArray(input) || input.length > 64) return null;
    const result: FactCandidate[] = [];
    for (let i = 0; i < input.length; i++) {
      const entry = Object.getOwnPropertyDescriptor(input, String(i));
      if (!entry || !entry.enumerable || !Object.hasOwn(entry, "value")) return null;
      const item: unknown = entry.value;
      if (!item || typeof item !== "object" || Array.isArray(item)) return null;
      const proto = Object.getPrototypeOf(item);
      if (proto !== Object.prototype && proto !== null) return null;
      if (Reflect.ownKeys(item).length !== candidateKeys.length) return null;
      const fields: Record<string, unknown> = Object.create(null);
      for (const key of candidateKeys) {
        const field = Object.getOwnPropertyDescriptor(item, key);
        if (!field || !field.enumerable || !Object.hasOwn(field, "value")) return null;
        fields[key] = field.value;
      }
      // Only the snapshot is passed to the existing scoped value validation.
      result.push(Object.freeze(fields) as unknown as FactCandidate);
    }
    return Object.freeze(result);
  } catch {
    return null;
  }
}

export function resolveFact(scope: FactScope, candidates: readonly FactCandidate[]): FactResolution {
  if (!scope || !boundedId(scope.companyId) || !boundedId(scope.actorId) || !boundedId(scope.field) ||
      !instant(scope.nowMs) || typeof scope.verifiedOnly !== "boolean" || !Array.isArray(candidates) ||
      candidates.length > 64) return { kind: "unknown", reason: "invalid" };
  const snapshot = snapshotFactCandidates(candidates);
  if (!snapshot) return { kind: "unknown", reason: "invalid" };
  const ids = new Set<string>();
  const usable: FactCandidate[] = [];
  for (const candidate of snapshot) {
    if (!validCandidate(candidate, scope) || ids.has(candidate.evidenceId)) return { kind: "unknown", reason: "invalid" };
    ids.add(candidate.evidenceId);
    if (!candidate.verified || candidate.observedAt > scope.nowMs || candidate.expiresAt <= scope.nowMs) continue;
    if (scope.verifiedOnly && (candidate.source === "default" || candidate.source === "computation")) continue;
    usable.push(candidate);
  }
  for (const source of order) {
    const matching = usable.filter(candidate => candidate.source === source);
    if (!matching.length) continue;
    if (matching.some(candidate => candidate.value !== matching[0].value)) return { kind: "unknown", reason: "conflict" };
    // A stable tie-break preserves provenance independently of candidate order.
    matching.sort((a, b) => a.evidenceId < b.evidenceId ? -1 : a.evidenceId > b.evidenceId ? 1 : 0);
    const selected = matching[0];
    return Object.freeze({
      kind: source === "explicit" || source === "canonical" ? "known" : "suggested",
      value: selected.value, source, evidenceId: selected.evidenceId,
      revision: selected.revision, expiresAt: selected.expiresAt,
    });
  }
  return { kind: "unknown", reason: "missing" };
}
