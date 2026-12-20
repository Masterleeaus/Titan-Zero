// Read-only V25 projection. Caller must load an authorized, complete, fresh snapshot.
// The canonical lifecycle remains the only authority for completion.
import { planJobTransition } from "./job-lifecycle.mjs";

const blockers = new Map([
  ["Invalid job transition", "job_not_in_progress"],
  ["Finish all visits and complete at least one", "visits_outstanding"],
  ["Completion evidence required", "completion_evidence_missing"],
  ["Required completion criteria outstanding", "required_criteria_outstanding"],
]);

// Adapted from the required-criteria / terminal-visit behavior in
// Titan-Zero-Field-Service-Workforce/packages/domain/src/completion-criteria.ts
// at e74cfa4523de1fc33fa7c7b867cc90accecc2923. Native evidence is stricter.
// Counts are advisory only and never authorize completion or an effect.
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const visitStates = new Set(["scheduled", "arrived", "in_progress", "completed", "cancelled"]);
const note = value => typeof value === "string" && value.trim().length > 0;
function completionProgress(companyId, job, snapshot) {
  const { visits, signoffs, criteria } = snapshot ?? {};
  if (!uuid(companyId) || !job || job.companyId !== companyId || !uuid(job.id) ||
      !Array.isArray(visits) || !Array.isArray(signoffs) || !Array.isArray(criteria)) return null;
  const seen = new Set();
  for (const v of visits) {
    if (!v || !uuid(v.id) || v.companyId !== companyId || v.workOrderId !== job.id ||
        !visitStates.has(v.status) || seen.has(v.id.toLowerCase())) return null;
    seen.add(v.id.toLowerCase());
  }
  const signed = new Set(), signatureIds = new Set();
  const visitIds = new Set(visits.map(v => v.id));
  for (const s of signoffs) {
    if (!s || !uuid(s.id) || s.companyId !== companyId || !visitIds.has(s.visitId) ||
        !note(s.signerName) || signatureIds.has(s.id.toLowerCase())) return null;
    signatureIds.add(s.id.toLowerCase());
    signed.add(s.visitId);
  }
  if (criteria.some(c => !c || typeof c.required !== "boolean" || typeof c.completed !== "boolean")) return null;
  const completed = visits.filter(v => v.status === "completed");
  const cancelled = visits.filter(v => v.status === "cancelled").length;
  const required = criteria.filter(c => c.required);
  return Object.freeze({
    totalVisits: visits.length,
    completedVisits: completed.length,
    cancelledVisits: cancelled,
    outstandingVisits: visits.length - completed.length - cancelled,
    missingEvidenceVisits: completed.filter(v => !note(v.techNotes) && !signed.has(v.id)).length,
    requiredCriteria: required.length,
    remainingRequiredCriteria: required.filter(c => !c.completed).length
  });
}

export function jobCompletionReadiness(companyId, job, snapshot, now) {
  try {
    const transition = planJobTransition(companyId, job, "completed", now, snapshot);
    return Object.freeze({ state: transition === null ? "already_completed" : "ready", blocker: null, progress: completionProgress(companyId, job, snapshot) });
  } catch (error) {
    // Unexpected, invalid or cross-company snapshots fail closed. Do not expose raw errors or record details.
    const blocker = error instanceof Error ? blockers.get(error.message) : undefined;
    if (!blocker) throw new Error("Completion readiness unavailable");
    return Object.freeze({ state: "blocked", blocker, progress: completionProgress(companyId, job, snapshot) });
  }
}
