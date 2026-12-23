/**
 * Fail-closed publication policy for imported course revisions.
 *
 * This module is deliberately pure. Callers must obtain the import-validation receipt and
 * approval record from trusted server-side storage; client-provided values are not evidence.
 * Source review state is retained as provenance and never treated as Titan Zero approval.
 */
export type ImportedCourseTargetStatus = "DRAFT" | "REVIEW" | "PUBLISHED";

export interface CourseImportValidationReceipt {
  /** The importer has validated the package structure, lesson mappings and source provenance. */
  complete: boolean;
  /** Exact revision hash covered by the structural validation. */
  contentHash: string;
  /** Exact immutable donor commit from which the revision was imported. */
  sourceCommit: string;
}

export interface CourseContentApproval {
  status: "PENDING" | "APPROVED" | "REJECTED" | "REVOKED";
  /** Identity of the human reviewer, supplied by the authenticated server context. */
  reviewerId: string;
  /** Exact imported lesson revision hash approved by the reviewer. */
  contentHash: string;
  /** Exact donor commit represented by the approved revision. */
  sourceCommit: string;
  /** Stable audit-record identifier. */
  approvalId: string;
  /** ISO timestamp recorded by the server when the decision was made. */
  decidedAt: string;
}

export interface ImportedCourseRevisionPublicationInput {
  targetStatus: ImportedCourseTargetStatus;
  /** Preserve this value for provenance; it is not an approval decision. */
  sourceStatus: string;
  contentHash: string;
  sourceCommit: string;
  validation: CourseImportValidationReceipt | null;
  approval: CourseContentApproval | null;
}

export type PublicationGateResult =
  | { allowed: true }
  | {
      allowed: false;
      code:
        | "TARGET_NOT_PUBLISHED"
        | "IMPORT_NOT_VALIDATED"
        | "IMPORT_REVISION_MISMATCH"
        | "APPROVAL_REQUIRED"
        | "APPROVAL_NOT_VALID"
        | "APPROVAL_REVISION_MISMATCH";
      reason: string;
    };

const nonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const isIsoTimestamp = (value: unknown): value is string =>
  nonEmpty(value) && Number.isFinite(Date.parse(value)) && /^\d{4}-\d{2}-\d{2}T/.test(value);

const isSha256 = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);

const isSourceCommit = (value: unknown): value is string =>
  typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value);

/**
 * Returns whether an imported revision may be learner-visible.
 *
 * This is an additional gate to the existing enrolment, tenant and role checks. A source
 * status of PUBLISHED is not enough: the target revision must carry a complete import receipt
 * and an explicit, revision-bound human approval. Conversely, later source status changes do
 * not erase the status captured in the import provenance record.
 */
export function canPublishImportedCourseRevision(
  input: ImportedCourseRevisionPublicationInput,
): PublicationGateResult {
  if (input.targetStatus !== "PUBLISHED") {
    return {
      allowed: false,
      code: "TARGET_NOT_PUBLISHED",
      reason: "Imported course content is not published in Titan Zero.",
    };
  }

  if (!input.validation?.complete) {
    return {
      allowed: false,
      code: "IMPORT_NOT_VALIDATED",
      reason: "The imported course package has no complete server-side validation receipt.",
    };
  }

  if (
    !nonEmpty(input.sourceStatus)
    || !isSha256(input.contentHash)
    || !isSourceCommit(input.sourceCommit)
    || input.validation.contentHash !== input.contentHash
    || input.validation.sourceCommit !== input.sourceCommit
  ) {
    return {
      allowed: false,
      code: "IMPORT_REVISION_MISMATCH",
      reason: "The validation receipt does not cover this exact imported revision.",
    };
  }

  const approval = input.approval;
  if (!approval) {
    return {
      allowed: false,
      code: "APPROVAL_REQUIRED",
      reason: "An explicit human approval is required before imported course content is learner-visible.",
    };
  }

  if (
    approval.status !== "APPROVED"
    || !nonEmpty(approval.reviewerId)
    || !nonEmpty(approval.approvalId)
    || !isIsoTimestamp(approval.decidedAt)
  ) {
    return {
      allowed: false,
      code: "APPROVAL_NOT_VALID",
      reason: "The recorded course-content decision is not a complete active approval.",
    };
  }

  if (approval.contentHash !== input.contentHash || approval.sourceCommit !== input.sourceCommit) {
    return {
      allowed: false,
      code: "APPROVAL_REVISION_MISMATCH",
      reason: "The approval does not cover this exact imported revision and source commit.",
    };
  }

  return { allowed: true };
}
