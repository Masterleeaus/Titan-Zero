/**
 * Idempotency rules for booking writes (#630).
 *
 * Behaviour taken from Scheduled's native engine (NativeBookingEngine idempotency key and request_hash)
 * and booking sidecar (BookingCreationReplayProof, BookingMutationLedger; Masterleeaus/Scheduled d0e1539,
 * MIT, Titan Zero). Rewritten here; no donor code is copied.
 *
 *   - The key is 8 to 100 characters of letters, digits and . _ : -
 *   - Each write stores sha256 of its canonical request next to the key, per company and operation.
 *   - Same key and same fingerprint: return the stored result (never re-run, never re-price).
 *   - Same key and a different fingerprint: 409, nothing is written.
 */
import { createHash } from "node:crypto";
import { ChatbotError } from "../chatbot-scope.ts";
import { BookingValidationError } from "./validation.ts";

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,100}$/;

/** Each operation has its own key space, so one key cannot replay a create as a cancel. */
export const IDEMPOTENT_OPERATIONS = ["create", "reschedule", "cancel", "series"] as const;
export type IdempotentOperation = (typeof IDEMPOTENT_OPERATIONS)[number];

export function assertIdempotencyKey(key: unknown): string {
  if (typeof key !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new BookingValidationError(["idempotencyKey must be 8 to 100 letters, digits or . _ : -"]);
  }
  return key;
}

function canonical(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonical(v);
    }
    return out;
  }
  return value;
}

/** Stable JSON: object keys sorted, Dates as ISO strings, undefined fields dropped. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

/**
 * Fingerprint of one write. The company, operation and actor are part of it, so the same body sent by
 * another company, as another operation or by another actor never counts as a replay.
 */
export function requestFingerprint(
  companyId: string,
  operation: IdempotentOperation,
  actor: string,
  request: unknown,
): string {
  return createHash("sha256").update(canonicalJson({ actor, companyId, operation, request })).digest("hex");
}

export type ReplayDecision<T> = { kind: "new" } | { kind: "replay"; result: T };

/** Decides what to do with a write given the stored entry for its key, if any. */
export function decideReplay<T>(
  stored: { fingerprint: string; result: T } | null | undefined,
  fingerprint: string,
): ReplayDecision<T> {
  if (!stored) return { kind: "new" };
  if (stored.fingerprint !== fingerprint) {
    throw new ChatbotError("That idempotency key was already used for a different request", 409);
  }
  return { kind: "replay", result: stored.result };
}
