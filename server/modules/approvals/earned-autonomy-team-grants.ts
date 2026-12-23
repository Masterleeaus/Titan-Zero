/**
 * #931 / #489: owner grants for Agent Team customer emails, and their use at dispatch (migration 0092).
 *
 * Owner decision, 23 December 2026: a grant lasts at most 30 days or 50 emails, whichever comes first, then the team
 * asks before each email again. The owner can grant less, or revoke at any time.
 *
 * - teamGrantPolicy is the canonical ceiling for a team email scope. Its digest is bound into every grant, so changing
 *   the ceiling stops older grants.
 * - createTeamGrantDecisions records or revokes a grant through the reviewed grant service: owner only, the evidence
 *   must qualify (20 verified outputs and 30 supervised days in the current period), and the owner must confirm the
 *   exact evidence snapshot and ceiling shown to them.
 * - createTeamGrantConsumer is the dispatch check: one use per call key, counted against the grant in the database,
 *   with the grant's expiry, current ceiling, the owner and the supervision period rechecked on every use.
 * Only these team email scopes can be granted here. Money and outgoing transfers are never covered.
 */
import { randomUUID } from 'node:crypto';
import { withTenant, type TenantPool } from '../../infrastructure/database/tenant-context.ts';
import { hashAction } from './approval-signing.ts';
import type { AutonomyScope } from './earned-autonomy.ts';
import { createReviewedGrantService, type GrantPolicy, type ReviewedGrant } from './earned-autonomy-grants.ts';
import { createReviewedGrantTransaction } from './earned-autonomy-grants-pg.ts';
import {
  isTeamEmailAutonomyScope, TEAM_EMAIL_AUTONOMY_ACTION, TEAM_EMAIL_AUTONOMY_POLICY_REVISION,
  TEAM_GRANT_MAX_DAYS, TEAM_GRANT_MAX_EMAILS,
} from '../../workforce/runtime/team-autonomy-scope.ts';

const DAY = 86_400_000;
const KEY = /^[0-9a-f]{64}$/;

/** Digest of the team email ceiling. The same value is bound into grants and checked at dispatch. */
export function teamGrantConstraintsDigest(): string {
  return hashAction('autonomy.team-email.constraints.v1', {
    action: TEAM_EMAIL_AUTONOMY_ACTION, policyRevision: TEAM_EMAIL_AUTONOMY_POLICY_REVISION,
    maxLevel: 'auto', maxActions: TEAM_GRANT_MAX_EMAILS, maxDays: TEAM_GRANT_MAX_DAYS,
  });
}

/** The ceiling for a team email scope, or null for any other scope. */
export function teamGrantPolicy(scope: AutonomyScope, now: Date): GrantPolicy | null {
  if (!isTeamEmailAutonomyScope(scope) || !Number.isFinite(now.getTime())) return null;
  return {
    scope: { ...scope }, effect: 'non_transfer', constraintsDigest: teamGrantConstraintsDigest(),
    maxLevel: 'auto', maxActions: TEAM_GRANT_MAX_EMAILS, latestExpiry: new Date(now.getTime() + TEAM_GRANT_MAX_DAYS * DAY).toISOString(),
  };
}

export interface TeamGrantRequest {
  expectedSnapshotDigest: string;
  expectedConstraintsDigest: string;
  maxActions: number;
  days: number;
  confirmed: true;
}

export type TeamGrantDecisionResult =
  | { ok: true; grant: Pick<ReviewedGrant, 'grantId' | 'maxActions' | 'expiresAt'> }
  | { ok: false; reason: 'invalid' | 'not_grantable' };

export interface TeamGrantDecisions {
  grant(scope: AutonomyScope, ownerId: string, request: unknown): Promise<TeamGrantDecisionResult>;
  revoke(scope: AutonomyScope, ownerId: string, grantId: unknown): Promise<boolean>;
}

function parseRequest(v: unknown): TeamGrantRequest | null {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (r.confirmed !== true || typeof r.expectedSnapshotDigest !== 'string' || !KEY.test(r.expectedSnapshotDigest) ||
    typeof r.expectedConstraintsDigest !== 'string' || !KEY.test(r.expectedConstraintsDigest) ||
    !Number.isInteger(r.maxActions) || (r.maxActions as number) < 1 || (r.maxActions as number) > TEAM_GRANT_MAX_EMAILS ||
    !Number.isInteger(r.days) || (r.days as number) < 1 || (r.days as number) > TEAM_GRANT_MAX_DAYS) return null;
  return { expectedSnapshotDigest: r.expectedSnapshotDigest, expectedConstraintsDigest: r.expectedConstraintsDigest,
    maxActions: r.maxActions as number, days: r.days as number, confirmed: true };
}

export function createTeamGrantDecisions(pool: TenantPool, now: () => Date = () => new Date(), newId: () => string = randomUUID): TeamGrantDecisions {
  const service = createReviewedGrantService(createReviewedGrantTransaction(pool, async (_db, scope) => teamGrantPolicy(scope, now())), now);
  return {
    async grant(scope, ownerId, request) {
      const parsed = parseRequest(request);
      if (!parsed) return { ok: false, reason: 'invalid' };
      if (!isTeamEmailAutonomyScope(scope)) return { ok: false, reason: 'not_grantable' };
      const at = now();
      const grant = await service.record(scope, ownerId, {
        grantId: `team-grant-${newId()}`, expectedSnapshotDigest: parsed.expectedSnapshotDigest,
        expectedConstraintsDigest: parsed.expectedConstraintsDigest, maxLevel: 'auto', maxActions: parsed.maxActions,
        // Whole days from now, never past the ceiling's latest expiry.
        expiresAt: new Date(at.getTime() + parsed.days * DAY - 1000).toISOString(), confirmed: true,
      });
      return grant ? { ok: true, grant: { grantId: grant.grantId, maxActions: grant.maxActions, expiresAt: grant.expiresAt } } : { ok: false, reason: 'not_grantable' };
    },
    async revoke(scope, ownerId, grantId) {
      if (!isTeamEmailAutonomyScope(scope) || typeof grantId !== 'string') return false;
      return service.revoke(scope, ownerId, grantId);
    },
  };
}

export interface TeamGrantUse {
  companyId: string; teamId: string; toolId: string; risk: string;
  /** Stable for one call, so a retry reuses its use. */
  useKey: string;
}

export interface TeamGrantConsumer {
  /** The grant id that covers this call, counted as one use, or null when the call must ask for approval as usual. */
  consume(use: TeamGrantUse): Promise<string | null>;
}

export function createTeamGrantConsumer(pool: TenantPool): TeamGrantConsumer {
  return {
    async consume(use) {
      const scope = { companyId: use.companyId, domain: use.teamId, action: use.toolId, risk: use.risk, policyRevision: TEAM_EMAIL_AUTONOMY_POLICY_REVISION };
      if (!isTeamEmailAutonomyScope(scope) || !['low', 'medium', 'high', 'critical'].includes(use.risk) || !KEY.test(use.useKey)) return null;
      return withTenant(pool, use.companyId, async (db) => {
        const rows = (await db.query<{ grant_id: string | null }>(
          'SELECT public.consume_autonomy_grant($1,$2,$3,$4,$5,$6,$7) AS grant_id',
          [use.companyId, scope.domain, scope.action, scope.risk, scope.policyRevision, teamGrantConstraintsDigest(), use.useKey])).rows;
        const id = rows[0]?.grant_id;
        return typeof id === 'string' && id !== '' ? id : null;
      }, { appRole: 'desk_app' });
    },
  };
}
