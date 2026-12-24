/**
 * Earned-autonomy scope for Agent Team customer emails (#489, #931). Owner decisions: 18 December 2026, offer more
 * independence after 20 correct outputs and 30 days; 22 December 2026, an email approved as written and sent counts,
 * a declined draft does not count and does not reset; 23 December 2026, a grant lasts at most 30 days or 50 emails,
 * whichever comes first. Customer email moves no money, so it is a non-transfer scope.
 * No imports, so the owner dashboard can classify these scopes without loading the workforce runtime.
 */
export const TEAM_EMAIL_AUTONOMY_ACTION = 'customer_messages.send';
/** Bump when what counts changes, so earlier evidence is not carried into a new rule. */
export const TEAM_EMAIL_AUTONOMY_POLICY_REVISION = 'team-email.v1';
export const TEAM_AUTONOMY_DOMAINS: readonly string[] = Object.freeze(['sales', 'operations', 'finance-admin']);
/** The longest a grant may last, in days (owner decision, 23 December 2026). */
export const TEAM_GRANT_MAX_DAYS = 30;
/** The most emails one grant may cover (owner decision, 23 December 2026). */
export const TEAM_GRANT_MAX_EMAILS = 50;

export function isTeamEmailAutonomyScope(scope: { domain: string; action: string; policyRevision: string }): boolean {
  return TEAM_AUTONOMY_DOMAINS.includes(scope.domain) && scope.action === TEAM_EMAIL_AUTONOMY_ACTION &&
    scope.policyRevision === TEAM_EMAIL_AUTONOMY_POLICY_REVISION;
}
