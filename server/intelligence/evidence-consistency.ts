// Donor behavioral adaptation: titan-intelligence/core/{divergence-intelligence,evidence-independence}.ts
// e74cfa4523de1fc33fa7c7b867cc90accecc2923.
// Input is already validated and tenant-scoped by contracts.ts. Source diversity
// cannot make contradictory evidence about the same immutable revision consistent.
// No authority, inference, provenance attestation, or mutation.
import type { Evidence, Scalar } from './contracts.ts';

export function hasEvidenceContradiction(evidence: readonly Evidence[]): boolean {
  const observed = new Map<string, Scalar>();
  for (const item of evidence) {
    const key = JSON.stringify([item.companyId, item.recordId, item.field, item.revision]);
    if (observed.has(key) && observed.get(key) !== item.value) return true;
    observed.set(key, item.value);
  }
  return false;
}
