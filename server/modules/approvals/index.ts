import type { Express, RequestHandler } from 'express';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { authenticateToken } from '../../middleware/auth';
import { requireCompanyScope } from '../../middleware/company-scope';
import { withTenant, type TenantPool, type TenantQueryClient } from '../../infrastructure/database/tenant-context';
import { ApprovalService, type ApprovalDb, type RedactFn, type TenantRunner } from './approval-service';
import { APPROVAL_ROUTES, createApprovalRouter, type TeamApprovalRouteDeps } from './approval-routes';
import { createAutonomyDashboardReader, type AutonomyDashboardReader } from './earned-autonomy-dashboard.ts';
import type { AutonomyVerificationService } from './earned-autonomy-verification.ts';
import { createTeamGrantDecisions, type TeamGrantDecisions } from './earned-autonomy-team-grants.ts';
import type { ApprovalMessageTx, MessageStatusWrite, TransactionRunner, ApprovalDecisionWrite } from './apply-atomic';

export { ApprovalService, parseRuleInput, defaultRedact } from './approval-service';
export type { ApprovalStatus, ApprovalView, GateActionInput, GateActionResult, RuleInput, RuleView, TenantRunner } from './approval-service';
export { createApprovalGate } from './approval-gate-adapter';
export type { ApprovalServiceLike } from './approval-gate-adapter';
export { evaluatePolicy } from './policy-engine';
export type { ApprovalRequest, Policy, PolicyRule, PolicyDecision, DecisionType, MatcherValue } from './types';

/**
 * Writes for one company's approval decision, run on a client that already has the tenant set.
 * The approval update is conditional on pending and unexpired. The message update is conditional
 * on the message belonging to this approval and still awaiting it. Both are scoped by company_id.
 *
 * inbox_messages has no 'skipped' status and no skip_reason column (migrations/DRAFT_inbox.sql),
 * so a rejected message is stored as 'rejected'. The skip reason is not persisted.
 */
export function sqlApprovalMessageTx(client: TenantQueryClient): ApprovalMessageTx {
  return {
    async writeApprovalDecision(write: ApprovalDecisionWrite): Promise<boolean> {
      const result = await client.query(
        `UPDATE approvals
            SET status = $3, decided_by = $4, decided_at = $5, decision_reason = $6, updated_at = $5
          WHERE company_id = $1 AND id = $2 AND status = 'pending' AND expires_at > $5
            AND NOT (context ? 'teamId')
          RETURNING id`,
        [write.companyId, write.approvalId, write.decision, write.decidedBy, write.decidedAt, write.reason]
      );
      return result.rows.length === 1;
    },
    async writeMessageStatus(write: MessageStatusWrite): Promise<boolean> {
      const storedStatus = write.nextStatus === 'queued' ? 'queued' : 'rejected';
      const queuedAt = write.nextStatus === 'queued' ? write.updatedAt : null;
      const result = await client.query(
        `UPDATE inbox_messages
            SET status = $5, queued_at = COALESCE($6, queued_at), updated_at = $7
          WHERE company_id = $1 AND id = $2 AND approval_id = $3 AND status = $4
          RETURNING id`,
        [write.companyId, write.messageId, write.approvalId, write.expectedStatus, storedStatus, queuedAt, write.updatedAt]
      );
      return result.rows.length === 1;
    },
  };
}

/**
 * Agent Team request decisions and the company's owner-only amount (issue 489), backed by the app pool in
 * server/db.ts. The pool and the stores load on first use, so importing this module needs no DATABASE_URL.
 */
export const poolTeamApprovals: TeamApprovalRouteDeps = {
  async decide(input) {
    const [{ pool }, { createTeamApprovalDecisions }] = await Promise.all([
      import('../../db'),
      import('../../workforce/capabilities/team-approval-decisions.ts'),
    ]);
    return createTeamApprovalDecisions({ pool: pool as unknown as TenantPool }).decide(input);
  },
  async readLimit(companyId, actorUserId) {
    const [{ pool }, { createTeamApprovalAuthority }] = await Promise.all([
      import('../../db'),
      import('../../workforce/capabilities/team-approval-authority-store.ts'),
    ]);
    return createTeamApprovalAuthority({ pool: pool as unknown as TenantPool }).read(companyId, actorUserId);
  },
  async setLimit(companyId, actorUserId, ownerOnlyAboveCents, expectedRevision) {
    const [{ pool }, { createTeamApprovalAuthority }] = await Promise.all([
      import('../../db'),
      import('../../workforce/capabilities/team-approval-authority-store.ts'),
    ]);
    return createTeamApprovalAuthority({ pool: pool as unknown as TenantPool }).set(companyId, actorUserId, ownerOnlyAboveCents, expectedRevision);
  },
};

/**
 * Returns a transaction runner for one company, backed by the app pool in server/db.ts.
 * Each runInTransaction opens one withTenant transaction (BEGIN, restricted role, company
 * setting, COMMIT or ROLLBACK), so the approval write and the message write commit together.
 */
export function poolTransactionsFor(companyId: string): TransactionRunner {
  return {
    async runInTransaction<T>(callback: (tx: ApprovalMessageTx) => Promise<T>): Promise<T> {
      const { pool } = await import('../../db');
      return withTenant(pool as unknown as TenantPool, companyId, (client) => callback(sqlApprovalMessageTx(client)));
    },
  };
}

export interface ApprovalModuleOptions {
  /**
   * Tenant runner. Defaults to a runner bound to the app pool in server/db.ts (loaded lazily,
   * so importing this module does not require DATABASE_URL). Not needed when `service` is given.
   */
  tenant?: TenantRunner;
  /**
   * Returns a transaction runner per company for approval decisions. Defaults to
   * poolTransactionsFor. Without it, decide routes return 503.
   */
  transactionsFor?: (companyId: string) => TransactionRunner;
  /** Agent Team request decisions and the owner-only amount. Defaults to poolTeamApprovals. */
  teamApprovals?: TeamApprovalRouteDeps;
  autonomyDashboard?: AutonomyDashboardReader;
  /** No production default. Requires an authenticated canonical source resolver. */
  autonomyVerification?: AutonomyVerificationService;
  /** Owner grants for qualified Agent Team email scopes. Defaults to the app pool (migration 0092). */
  autonomyGrants?: TeamGrantDecisions;
  service?: ApprovalService;
  /** Defaults to authenticateToken from server/middleware/auth.ts. */
  authenticate?: RequestHandler;
  /** Defaults to /api/approvals. */
  basePath?: string;
  redact?: RedactFn;
}

export interface ApprovalModuleRegistration {
  registered: true;
  paths: string[];
}

/**
 * Runs each call inside withTenant on the app pool, with a drizzle handle bound to the
 * pinned transaction client. Every query therefore runs under the company's session setting.
 */
export const poolTenantRunner: TenantRunner = {
  async run<T>(companyId: string, fn: (db: ApprovalDb) => Promise<T>): Promise<T> {
    const { pool } = await import('../../db');
    return withTenant(pool as unknown as TenantPool, companyId, (client) =>
      fn(drizzle(client as unknown as PoolClient) as unknown as ApprovalDb)
    );
  },
};

/**
 * Mounts the approvals routes on the Express app. Every route runs authenticate, then
 * requireCompanyScope() (company from the verified token only), then its role check.
 * Returns the list of "METHOD path" entries that were mounted.
 */
export function registerApprovalModule(
  app: Pick<Express, 'use'>,
  options: ApprovalModuleOptions = {}
): ApprovalModuleRegistration {
  const basePath = options.basePath ?? '/api/approvals';
  const service = options.service ?? new ApprovalService({ tenant: options.tenant ?? poolTenantRunner, redact: options.redact });
  const authenticate = options.authenticate ?? (authenticateToken as unknown as RequestHandler);

  const transactionsFor = options.transactionsFor ?? poolTransactionsFor;

  const teamApprovals = options.teamApprovals ?? poolTeamApprovals;

  const autonomyDashboard=options.autonomyDashboard??{async read(companyId:string,actorId:string){
    const {pool}=await import('../../db');
    return createAutonomyDashboardReader(pool as unknown as TenantPool).read(companyId,actorId);
  }};
  const autonomyGrants:TeamGrantDecisions=options.autonomyGrants??{
    async grant(scope,ownerId,request){const {pool}=await import('../../db');return createTeamGrantDecisions(pool as unknown as TenantPool).grant(scope,ownerId,request);},
    async revoke(scope,ownerId,grantId){const {pool}=await import('../../db');return createTeamGrantDecisions(pool as unknown as TenantPool).revoke(scope,ownerId,grantId);},
  };
  app.use(basePath, authenticate, requireCompanyScope(), createApprovalRouter(service, { transactionsFor, teamApprovals, autonomyDashboard, autonomyVerification:options.autonomyVerification, autonomyGrants }));

  return {
    registered: true,
    paths: APPROVAL_ROUTES.map((route) => `${route.method} ${basePath}${route.path === '/' ? '' : route.path}`),
  };
}
