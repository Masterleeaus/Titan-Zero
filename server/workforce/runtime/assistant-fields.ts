/**
 * #474/#1089: which kind of Assistant request a reactive model run is for. The route picks it
 * from the branch it took, never from prompt text or a client hint, and createRun persists it in
 * the immutable run.created audit, so the token policy can give each kind its own limits.
 * Owner decision (Jason, 20 Dec 2026): per-field limits as proposed on #474.
 */
export const ASSISTANT_DRAFT_FIELDS = Object.freeze(['general_reply', 'follow_up', 'draft', 'revise_draft'] as const);
export type AssistantDraftField = (typeof ASSISTANT_DRAFT_FIELDS)[number];
export function isAssistantDraftField(value: unknown): value is AssistantDraftField {
  return typeof value === 'string' && (ASSISTANT_DRAFT_FIELDS as readonly string[]).includes(value);
}
/** Token policy scope for each Assistant request kind. The business review has its own scope. */
export const ASSISTANT_FIELD_SCOPES = Object.freeze({
  general_reply: Object.freeze({ domain: 'assistant', action: 'general_reply', field: 'question' }),
  follow_up: Object.freeze({ domain: 'assistant', action: 'general_reply', field: 'follow_up' }),
  draft: Object.freeze({ domain: 'assistant', action: 'draft', field: 'text' }),
  revise_draft: Object.freeze({ domain: 'assistant', action: 'revise_draft', field: 'previous_draft' }),
} satisfies Record<AssistantDraftField, { domain: string; action: string; field: string }>);
export const ASSISTANT_BUSINESS_REVIEW_SCOPE = Object.freeze({ domain: 'assistant', action: 'business_review', field: 'counts' });
