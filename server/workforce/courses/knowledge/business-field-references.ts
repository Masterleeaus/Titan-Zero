import { APPROVED_FIELD_KEYS } from "./policy.ts";

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const exact = /^\{\{business:([a-z][a-z0-9_]*\.[a-z][a-z0-9_]*)\}\}$/;
const inline = /\{\{business:([a-z][a-z0-9_]*\.[a-z][a-z0-9_]*)\}\}/g;

/** Reference names only from a learner-authorized, assessment-sanitized lesson. */
export function companyRecordReferenceKeys(lesson: unknown): string[] {
  if (!record(lesson)) return [];
  const keys = new Set<string>();
  const add = (key: string) => { if (!key.startsWith("assessment.") && APPROVED_FIELD_KEYS.has(key)) keys.add(key); };
  const scan = (value: unknown) => {
    if (typeof value === "string") for (const match of value.matchAll(inline)) add(match[1]);
  };
  if (Array.isArray(lesson.businessFields)) {
    for (const token of lesson.businessFields) {
      if (typeof token === "string") {
        const match = exact.exec(token);
        if (match) add(match[1]);
      }
    }
  }
  if (Array.isArray(lesson.instruction)) {
    for (const section of lesson.instruction) {
      if (record(section)) { scan(section.heading); scan(section.body); }
    }
  }
  for (const field of ["procedure", "equipmentAndPpe"]) {
    const values = lesson[field];
    if (Array.isArray(values)) for (const value of values) scan(value);
  }
  return [...keys].sort();
}
