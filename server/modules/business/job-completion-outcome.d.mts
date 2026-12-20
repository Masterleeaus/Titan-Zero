// Type contract for the canonical Job Completion read and internal-effect module.
import type { SqlExecutor } from '../../workforce/runtime/pg-store.ts';

export const MISSING_INVOICE_GRACE_MINUTES: 60;
export type CompletionProgress = Readonly<{
  totalVisits: number; completedVisits: number; cancelledVisits: number; outstandingVisits: number;
  missingEvidenceVisits: number; requiredCriteria: number; remainingRequiredCriteria: number;
}>;
export type JobCompletionReadiness = (
  | Readonly<{ state: 'ready' | 'already_completed'; blocker: null }>
  | Readonly<{ state: 'blocked'; blocker: 'job_not_in_progress' | 'visits_outstanding' | 'completion_evidence_missing' | 'required_criteria_outstanding' }>
) & Readonly<{ progress?: CompletionProgress | null }>;
export interface CompletionSummary {
  readonly kind: 'customer_completion_summary';
  readonly status: 'draft';
  readonly subject: string;
  readonly body: string;
  readonly facts: Readonly<{ completedAt: string; completedVisits: number }>;
}
export type CompletionInvoice =
  | { status: 'existing'; invoiceId: string }
  | { status: 'approval_required'; quoteId: string }
  | { status: 'blocked'; reason: string };
export interface CompletionVisitNotice {
  kind: 'visit.completed.internal';
  companyId: string;
  jobId: string;
  visitId: string;
  completedAt: string;
  evidencePresent: boolean;
  effectKey: string;
  staffTaskId: string | null;
}
export interface MissingCompletionInvoice {
  companyId: string;
  jobId: string;
  completedAt: string;
  reason: 'completed_job_missing_invoice';
  effectKey: string;
  staffTaskId: string | null;
}
export interface JobCompletionOutcome {
  companyId: string;
  jobId: string;
  jobStatus: string;
  readiness: JobCompletionReadiness;
  summary: CompletionSummary | null;
  summaryState: 'not_completed' | 'unverified' | 'verified';
  invoice: CompletionInvoice;
  notices: CompletionVisitNotice[];
  missingInvoice: MissingCompletionInvoice | null;
  graceMinutes: 60;
  planKey: string;
}
export function readJobCompletionOutcome(db: SqlExecutor, companyId: string, jobId: string): Promise<JobCompletionOutcome | null>;
export function ensureJobCompletionReviewEffects(db: SqlExecutor, companyId: string, actorId: string, jobId: string, planKey: string, runKey: string): Promise<{ createdCount: number; existingCount: number }>;
