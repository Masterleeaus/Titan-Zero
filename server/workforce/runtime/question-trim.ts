/**
 * #710 / #1089: shrink a question before it goes to the AI model (owner decision, Jason, 18 December 2026:
 * "questions need a way of being minimised"). These steps only remove what carries no meaning: extra
 * whitespace, and empty or missing fields in structured context. They never shorten words, reword text
 * or drop a value that is present. Optional context the request can do without is added later, only
 * while it fits the request's token cap (minimizeContext in domain-token-policy.ts).
 */

/** At most this many optional context fragments go with one request. */
export const MAX_OPTIONAL_CONTEXT = 8;
/** Longest single optional fragment accepted, in characters. */
export const MAX_OPTIONAL_FRAGMENT = 4000;
const MAX_DEPTH = 8;

/** Trims, joins runs of spaces and tabs, drops trailing spaces on each line and keeps at most one blank line. */
export function compactText(text: string): string {
  if (typeof text !== 'string') return '';
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Removes null, undefined, blank strings, empty arrays and empty objects, at any depth, and compacts each
 * string. Zero and false are values and stay. Returns undefined when nothing is left.
 */
export function compactValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') { const text = compactText(value); return text ? text : undefined; }
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'boolean') return value;
  if (depth >= MAX_DEPTH || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) {
    const items = value.map(item => compactValue(item, depth + 1)).filter(item => item !== undefined);
    return items.length ? items : undefined;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const kept = compactValue(item, depth + 1);
    if (kept !== undefined) out[key] = kept;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Compact JSON with empty fields removed, or an empty string when nothing is left. */
export function compactJson(value: unknown): string {
  const kept = compactValue(value);
  return kept === undefined ? '' : JSON.stringify(kept);
}

/** True when the value is a usable list of optional context fragments for one model request. */
export function validOptionalContext(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length <= MAX_OPTIONAL_CONTEXT &&
    value.every(item => typeof item === 'string' && item.trim().length > 0 && item.length <= MAX_OPTIONAL_FRAGMENT);
}
