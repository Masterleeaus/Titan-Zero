import { hasEvidenceContradiction } from './evidence-consistency.ts';

/**
 * Native deterministic-intelligence boundary (#735).
 * Context must be constructed from verified server identity, never from model or client input.
 * Evidence is a bounded projection, not a domain record or authorization. Proposals never dispatch.
 */
export const INTELLIGENCE_VERSION = 1;
export type Risk = "read" | "write" | "sensitive" | "external";
export type Scalar = string | number | boolean | null;
export interface TrustedContext {
  readonly companyId: string;
  readonly actorId: string;
  readonly purpose: string;
  readonly nowMs: number;
}
export interface Evidence {
  readonly companyId: string;
  readonly recordId: string;
  readonly revision: string;
  readonly source: string;
  readonly field: string;
  readonly value: Scalar;
  readonly observedAt: number;
  readonly expiresAt: number;
}
export interface Intent {
  readonly name: string;
  readonly slots: Readonly<Record<string, Scalar>>;
}
export interface IntelligenceRequest {
  readonly version: typeof INTELLIGENCE_VERSION;
  readonly intent: Intent;
  readonly evidence: readonly Evidence[];
}
export interface Option {
  readonly id: string;
  readonly evidenceRefs: readonly string[];
  readonly score: number | null;
  readonly uncertainty: "known" | "unknown";
}
export interface ActionProposal {
  readonly capability: string;
  readonly inputs: Readonly<Record<string, Scalar>>;
  readonly risk: Risk;
  readonly evidenceRefs: readonly string[];
  readonly expiresAt: number;
  readonly requiresPolicyCheck: true;
}
export type Decision =
  | { readonly kind: "recommend"; readonly option: Option; readonly proposal: ActionProposal; readonly reason: string }
  | { readonly kind: "abstain"; readonly reason: string };
export type Resolution =
  | { readonly kind: "resolved"; readonly decision: Decision }
  | { readonly kind: "clarify"; readonly missing: readonly string[] }
  | { readonly kind: "unavailable"; readonly reason: string };

const invalid = (): never => { throw new Error("INVALID_INTELLIGENCE_INPUT"); };
const dangerous = new Set(["__proto__", "prototype", "constructor"]);
function data(value: unknown, max: number): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return invalid();
  const keys = Reflect.ownKeys(value);
  if (keys.length > max) return invalid();
  const result: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    if (typeof key !== "string" || dangerous.has(key)) return invalid();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) return invalid();
    result[key] = descriptor.value;
  }
  return result;
}
function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const fields = data(value, keys.length);
  if (Object.keys(fields).length !== keys.length || keys.some(key => !Object.hasOwn(fields, key))) return invalid();
  return fields;
}
function identifier(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value) ||
      value.split(/[.:]/).some(part => dangerous.has(part))) return invalid();
  return value;
}
function scalar(value: unknown): Scalar {
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.length <= 2048) return value;
  return invalid();
}
function time(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return invalid();
  return value;
}
function slots(value: unknown): Readonly<Record<string, Scalar>> {
  const fields = data(value, 32);
  const result: Record<string, Scalar> = Object.create(null);
  for (const [key, item] of Object.entries(fields)) result[identifier(key)] = scalar(item);
  return Object.freeze(result);
}
/** Only the server supplies context. This check validates its shape, not identity or permissions. */
export function validateContext(input: TrustedContext): TrustedContext {
  const value = exact(input, ["companyId", "actorId", "purpose", "nowMs"]);
  return Object.freeze({
    companyId: identifier(value.companyId), actorId: identifier(value.actorId),
    purpose: identifier(value.purpose), nowMs: time(value.nowMs),
  });
}
/** A caller must obtain evidence from canonical scoped records and verify its revision before acting. */
export function validateEvidence(input: unknown, trusted: TrustedContext): Evidence {
  const context = validateContext(trusted);
  const value = exact(input, ["companyId", "recordId", "revision", "source", "field", "value", "observedAt", "expiresAt"]);
  const companyId = identifier(value.companyId);
  const observedAt = time(value.observedAt);
  const expiresAt = time(value.expiresAt);
  if (companyId !== context.companyId || observedAt > context.nowMs || expiresAt <= context.nowMs ||
      expiresAt <= observedAt) return invalid();
  return Object.freeze({
    companyId, recordId: identifier(value.recordId), revision: identifier(value.revision),
    source: identifier(value.source), field: identifier(value.field), value: scalar(value.value),
    observedAt, expiresAt,
  });
}
/** Accept only typed intent and evidence. Client-supplied actor, policy, risk or approval is rejected. */
export function validateRequest(input: unknown, trusted: TrustedContext): IntelligenceRequest {
  const context = validateContext(trusted);
  const value = exact(input, ["version", "intent", "evidence"]);
  if (value.version !== INTELLIGENCE_VERSION || !Array.isArray(value.evidence) || value.evidence.length > 64) return invalid();
  const raw = value.evidence;
  const evidence: Evidence[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(raw, String(i));
    if (!descriptor || !Object.hasOwn(descriptor, "value")) return invalid();
    const item = validateEvidence(descriptor.value, context);
    const key = JSON.stringify([item.source, item.recordId, item.field]);
    if (seen.has(key)) return invalid();
    seen.add(key);
    evidence.push(item);
  }
  // Different source labels cannot reconcile contradictory facts about one canonical revision.
  if (hasEvidenceContradiction(evidence)) return invalid();
  const intent = exact(value.intent, ["name", "slots"]);
  return Object.freeze({
    version: INTELLIGENCE_VERSION,
    intent: Object.freeze({ name: identifier(intent.name), slots: slots(intent.slots) }),
    evidence: Object.freeze(evidence),
  });
}
