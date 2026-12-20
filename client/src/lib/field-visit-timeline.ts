/**
 * Read-only visit lifecycle projection, adapted from the behavioral contract of
 * Titan-Zero-Field-Service-Workforce/packages/domain/src/visit-timeline.ts
 * (donor tree e74cfa4523de1fc33fa7c7b867cc90accecc2923).
 * Only native canonical visit timestamps; no activity ledger or write authority.
 */
export type FieldVisitTimelineInput = {
  scheduledStart: string | null;
  scheduledEnd: string | null;
  arrivedAt: string | null;
  completedAt: string | null;
};
export type FieldVisitEvent = {
  kind: "scheduled" | "arrived" | "completed";
  label: string;
  at: string;
  end: string | null;
  evidence: "planned" | "recorded";
};

function instant(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const day = value.slice(0, 10);
  const calendar = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(calendar) || new Date(calendar).toISOString().slice(0, 10) !== day) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

export function buildFieldVisitTimeline(visit: FieldVisitTimelineInput): FieldVisitEvent[] {
  const events: FieldVisitEvent[] = [];
  const start = instant(visit.scheduledStart);
  const end = instant(visit.scheduledEnd);
  const arrival = instant(visit.arrivedAt);
  const completion = instant(visit.completedAt);
  if (start) events.push({
    kind: "scheduled", label: "Scheduled", at: start,
    end: end && Date.parse(end) > Date.parse(start) ? end : null, evidence: "planned",
  });
  if (arrival) events.push({kind: "arrived", label: "Arrival recorded", at: arrival, end: null, evidence: "recorded"});
  if (completion) events.push({kind: "completed", label: "Completion recorded", at: completion, end: null, evidence: "recorded"});
  // Stable sorting preserves scheduled/arrival/completion order when timestamps tie.
  return events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
