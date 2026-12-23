import { INTELLIGENCE_VERSION, validateContext, validateRequest, type Intent, type TrustedContext, type Scalar } from './contracts.ts';
import { matchExactIntent, type IntentAliasDefinition } from './exact-intent-match.ts';
import { resolveFact, snapshotFactCandidates, type FactCandidate, type FactResolution } from './resolve-fact.ts';

/** Server-owned projection of the permitted capability's required scalar slots. */
export interface PreparationDefinition extends IntentAliasDefinition {
  readonly requiredSlots: readonly string[];
}
type KnownFact = Extract<FactResolution, { value: Scalar }>;
export type PreparedRequest =
  | { readonly kind: 'prepared'; readonly intent: Intent; readonly provenance: Readonly<Record<string, KnownFact>> }
  | { readonly kind: 'clarify'; readonly missing: readonly string[] }
  | { readonly kind: 'ambiguous'; readonly candidates: readonly string[] }
  | { readonly kind: 'unsupported' | 'invalid' };
const invalid = (): PreparedRequest => ({ kind: 'invalid' });
const reserved = new Set(['__proto__', 'prototype', 'constructor', 'companyid', 'company_id', 'tenantid', 'tenant_id', 'tenant', 'actorid', 'actor_id']);
const slotName = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_.:-]{0,127}$/.test(v) && !v.toLowerCase().split(/[.:]/).some(p => reserved.has(p));

// Donor security-boundary-hardening / question-resolver: validate all server-owned
// slot definitions before any route decision; malformed metadata cannot become a
// model fallback or ambiguity choice. Do not evaluate getters or infer authority.
function ownData(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object') return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
}

function catalogueRequiredSlots(definitions: readonly PreparationDefinition[]): Map<string, ReadonlySet<string>> | null {
  if (!Array.isArray(definitions) || definitions.length > 128) return null;
  const catalogue = new Map<string, ReadonlySet<string>>();
  for (let i = 0; i < definitions.length; i++) {
    const definition = ownData(definitions, String(i));
    const name = ownData(definition, 'name');
    const slots = ownData(definition, 'requiredSlots');
    if (typeof name !== 'string' || catalogue.has(name) || !Array.isArray(slots) || slots.length > 32) return null;
    const required = new Set<string>();
    for (let j = 0; j < slots.length; j++) {
      const field = ownData(slots, String(j));
      if (!slotName(field) || required.has(field)) return null;
      required.add(field);
    }
    catalogue.set(name, required);
  }
  return catalogue;
}

/** Pure preparation only. Caller must derive context, allowed definitions and facts from current authenticated
 * canonical records. This is not a registry, authorization check, provider fallback or dispatch path.
 * The caller must revalidate permissions and evidence revisions at the native action boundary. */
export function prepareLocalRequest(context: TrustedContext, text: unknown, definitions: readonly PreparationDefinition[], facts: readonly FactCandidate[]): PreparedRequest {
  try {
    const trusted = validateContext(context);
    // Scope and validate the entire bounded evidence projection before any route decision.
    // Unsupported/ambiguous requests must not turn malformed or foreign facts into fallback candidates.
    const snapshot = snapshotFactCandidates(facts);
    if (!snapshot) return invalid();
    const seen = new Set<string>();
    const factsByField = new Map<string, FactCandidate[]>();
    for (const fact of snapshot) {
      if (!fact || fact.companyId !== trusted.companyId || fact.actorId !== trusted.actorId ||
          !slotName(fact.field) || seen.has(fact.evidenceId)) return invalid();
      seen.add(fact.evidenceId);
      const group = factsByField.get(fact.field) ?? [];
      group.push(fact);
      factsByField.set(fact.field, group);
    }
    const resolvedFacts = new Map<string, FactResolution>();
    for (const [field, candidates] of factsByField) {
      const resolved = resolveFact({ companyId: trusted.companyId, actorId: trusted.actorId, field, nowMs: trusted.nowMs, verifiedOnly: true }, candidates);
      if (resolved.kind === 'unknown' && resolved.reason === 'invalid') return invalid();
      resolvedFacts.set(field, resolved);
    }
    const catalogue = catalogueRequiredSlots(definitions);
    if (!catalogue) return invalid();
    const match = matchExactIntent(text, definitions);
    if (match.kind === 'invalid') return invalid();
    // Merge84 preserves clarification options; retain only exact, server-scoped matches.
    // No heuristic ranking, chosen capability, evidence slots or execution authority.
    if (match.kind === 'ambiguous') return Object.freeze({ kind: 'ambiguous', candidates: match.candidates });
    if (match.kind === 'unmatched') return { kind: 'unsupported' };
    const required = catalogue.get(match.name);
    if (!required) return invalid();
    for (const field of resolvedFacts.keys()) if (!required.has(field)) return invalid();
    const slots: Record<string, Scalar> = Object.create(null);
    const provenance: Record<string, KnownFact> = Object.create(null);
    const missing: string[] = [];
    for (const field of required) {
      const resolved = resolvedFacts.get(field);
      if (resolved?.kind !== 'known') { missing.push(field); continue; }
      slots[field] = resolved.value;
      provenance[field] = resolved;
    }
    if (missing.length) return Object.freeze({ kind: 'clarify', missing: Object.freeze(missing) });
    // Validate only the intent shape; native caller still supplies and verifies canonical evidence.
    const { intent } = validateRequest({ version: INTELLIGENCE_VERSION, intent: { name: match.name, slots }, evidence: [] }, trusted);
    return Object.freeze({ kind: 'prepared', intent, provenance: Object.freeze(provenance) });
  } catch {
    return invalid();
  }
}
