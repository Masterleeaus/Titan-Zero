import { Router, type RequestHandler, type Response } from 'express';
import type { AutonomyDashboardReader } from './earned-autonomy-dashboard.ts';
import type { AutonomyVerificationService } from './earned-autonomy-verification.ts';
import type { TeamGrantDecisions } from './earned-autonomy-team-grants.ts';
import { requireRole, type AuthRequest } from '../../middleware/auth';
import { ApprovalService, parseRuleInput, type ApprovalStatus } from './approval-service';
import { applyApprovalDecision, type AppliedDecision, type TransactionRunner } from './apply-atomic';
import { logAuditEvent } from '../../services/audit-log';
import { logger } from '../../utils/logger.ts';

export interface ApprovalRouteDecisionDeps {
  /**
   * Returns a transaction runner bound to one company. Injected by the composition root.
   * When absent, approve and reject are refused with 503 (fail closed).
   */
  transactionsFor?: (companyId: string) => TransactionRunner;
  /**
   * Agent Team requests (issue 489). Injected by the composition root; when absent the team routes return 503.
   * Who may decide comes from the live company membership checked in PostgreSQL, not from the global user role.
   */
  teamApprovals?: TeamApprovalRouteDeps;
  autonomyDashboard?: AutonomyDashboardReader;
  autonomyVerification?: AutonomyVerificationService;
  /** #931/#489: owner grants for qualified Agent Team email scopes. Absent: the grant routes return 503. */
  autonomyGrants?: TeamGrantDecisions;
}

/** Result of deciding a team request. Mirrors workforce/capabilities/team-approval-decisions.ts. */
export type TeamDecisionOutcome =
  | { kind: 'decided'; approvalId: string; action: string; status: 'approved' | 'rejected'; amountCents: number | null; teamId: string }
  | { kind: 'not_found' }
  | { kind: 'not_team' }
  | { kind: 'not_pending'; status: string }
  | { kind: 'owner_required' }
  | { kind: 'forbidden' };

export interface TeamApprovalRouteDeps {
  decide(input: {
    companyId: string;
    approvalId: string;
    actorUserId: string;
    decision: 'approved' | 'rejected';
    reason?: string;
  }): Promise<TeamDecisionOutcome>;
  /** Owner or admin only. Throws an error with code 'forbidden' otherwise. */
  readLimit(companyId: string, actorUserId: string): Promise<{ ownerOnlyAboveCents: number; revision: number | null }>;
  /** Owner only. Throws an error with code 'forbidden', 'conflict' or 'invalid'. */
  setLimit(
    companyId: string,
    actorUserId: string,
    ownerOnlyAboveCents: number,
    expectedRevision: number | null
  ): Promise<{ ownerOnlyAboveCents: number; revision: number | null }>;
}

export interface ApprovalRouteDef {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
}

/** Mounted paths relative to the module base path. Kept next to the router so they stay in sync. */
export const APPROVAL_ROUTES: readonly ApprovalRouteDef[] = [
  { method: 'GET', path: '/' },
  { method: 'GET', path: '/team-limit' },
  { method: 'GET', path: '/autonomy-progress' },
  { method: 'POST', path: '/autonomy-verify' },
  { method: 'POST', path: '/autonomy-grant' },
  { method: 'POST', path: '/autonomy-revoke' },
  { method: 'PUT', path: '/team-limit' },
  { method: 'GET', path: '/rules' },
  { method: 'POST', path: '/rules' },
  { method: 'PUT', path: '/rules/:ruleId' },
  { method: 'DELETE', path: '/rules/:ruleId' },
  { method: 'GET', path: '/:id' },
  { method: 'POST', path: '/:id/approve' },
  { method: 'POST', path: '/:id/reject' },
  { method: 'POST', path: '/:id/team-approve' },
  { method: 'POST', path: '/:id/team-reject' },
  { method: 'POST', path: '/:id/revoke' },
  { method: 'POST', path: '/:id/resubmit' },
  { method: 'POST', path: '/:id/executed' },
];

const STATUSES: readonly ApprovalStatus[] = ['pending', 'approved', 'rejected', 'expired', 'revoked'];
/** The only body field a resubmit may carry. Action, company and actor are not editable. */
const RESUBMIT_FIELDS: readonly string[] = ['params'];
const ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

/**
 * Company scope comes only from res.locals.companyId, which requireCompanyScope sets
 * from the verified session. Request bodies, queries and params are never read for tenancy.
 */
function scopedCompanyId(res: Response): string | null {
  const value: unknown = res.locals.companyId;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function firstString(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return undefined;
}

function parseId(value: string | undefined): string | null {
  return value !== undefined && ID_PATTERN.test(value) ? value : null;
}

type ScopedHandler = (req: AuthRequest, res: Response, companyId: string) => Promise<void>;

/** Express 4 does not forward async rejections, so wrap handlers and pass errors to next(). */
function scoped(handler: ScopedHandler): RequestHandler {
  return (req, res, next) => {
    const companyId = scopedCompanyId(res);
    if (!companyId) {
      res.status(403).json({ error: 'Company scope not resolved' });
      return;
    }
    handler(req as AuthRequest, res, companyId).catch(next);
  };
}

/**
 * Post-commit side effect for a decision made through this route. Runs only after the
 * approval write and the message status write have committed, so it can never gate the action.
 * It writes the same approval.approved / approval.rejected audit event that
 * ApprovalService.decideApproval writes, using the same metadata shape.
 *
 * It also resolves any in-process waiter on the approval right away, through
 * ApprovalService.notifyDecision. That call and the audit write are independent: a notify failure
 * is logged and does not stop the audit write, and an audit failure does not undo the notify.
 *
 * Audit errors propagate. The decision is already committed, so the audit failure is surfaced rather than hidden.
 */
function publishDecision(
  service: ApprovalService,
  context: { decidedBy: string; approvalAction: string }
): (applied: Pick<AppliedDecision, 'companyId' | 'approvalId' | 'decision'>) => Promise<void> {
  return async (applied) => {
    try {
      service.notifyDecision(applied.companyId, applied.approvalId, applied.decision);
    } catch (error: unknown) {
      logger.error('[Approvals] Failed to notify waiters of decision', { approvalId: applied.approvalId, error });
    }
    await logAuditEvent({
      action: applied.decision === 'approved' ? 'approval.approved' : 'approval.rejected',
      userId: context.decidedBy.startsWith('dashboard:') ? context.decidedBy.slice('dashboard:'.length) : undefined,
      resourceType: 'approval',
      resourceId: applied.approvalId,
      metadata: { companyId: applied.companyId, action: context.approvalAction, decidedBy: context.decidedBy },
    });
  };
}

/** Error code thrown by the team limit store ('forbidden', 'conflict', 'invalid'), or undefined. */
function teamErrorCode(error: unknown): string | undefined {
  const code = error !== null && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  return code === 'forbidden' || code === 'conflict' || code === 'invalid' ? code : undefined;
}

const TEAM_ERROR_STATUS: Readonly<Record<string, number>> = { forbidden: 403, conflict: 409, invalid: 400 };
const TEAM_ERROR_TEXT: Readonly<Record<string, string>> = {
  forbidden: 'Only the company owner or an admin can do this',
  conflict: 'The amount changed since you read it. Read it again and retry.',
  invalid: 'ownerOnlyAboveCents must be a whole number of cents from 0 to 100000000000',
};

/** The message a send approval gates, taken from the approval params. Null if absent or malformed. */
function linkedMessageId(params: Record<string, unknown>): string | null {
  const value = params.messageId;
  return typeof value === 'string' && ID_PATTERN.test(value) ? value : null;
}

export function createApprovalRouter(service: ApprovalService, decisionDeps: ApprovalRouteDecisionDeps = {}): Router {
  const router = Router();
  const approverRoles = requireRole('admin', 'manager');
  const adminOnly = requireRole('admin');
  const executorRoles = requireRole('admin', 'agent');

  router.get('/', approverRoles, scoped(async (req, res, companyId) => {
    const rawStatus = firstString(req.query.status);
    if (rawStatus !== undefined && !(STATUSES as readonly string[]).includes(rawStatus)) {
      res.status(400).json({ error: `status must be one of ${STATUSES.join(', ')}` });
      return;
    }
    const limit = Number.parseInt(firstString(req.query.limit) ?? '50', 10);
    const approvals = await service.listApprovals(companyId, {
      status: rawStatus as ApprovalStatus | undefined,
      limit: Number.isFinite(limit) ? limit : 50,
    });
    res.json({ approvals });
  }));

  // Agent Team approval amount (issue 489). Registered before '/:id' so the path is not read as an approval id.
  // No global role check: the company membership is checked in PostgreSQL (owner or admin may read; owner sets).
  // Read-only owner review; no authority or grant mutation on this route.
  router.get('/autonomy-progress', scoped(async (req, res, companyId) => {
    res.set('Cache-Control','no-store');
    res.vary('Authorization');
    if (!req.userId) { res.status(401).json({error:'Authentication required'}); return; }
    if (!decisionDeps.autonomyDashboard) { res.status(503).json({error:'Trust review unavailable'}); return; }
    const result=await decisionDeps.autonomyDashboard.read(companyId,req.userId);
    if(result.kind==='forbidden'){res.status(403).json({error:'Company owner required'});return;}
    res.json(result.view);
  }));

  // Explicitly unavailable until a canonical source resolver and reviewed database
  // write boundary are supplied. No default route dependency grants verification.
  router.post('/autonomy-verify', scoped(async (req,res,companyId)=>{
    res.set('Cache-Control','no-store');
    if(!req.userId){res.status(401).json({error:'Authentication required'});return;}
    if(!decisionDeps.autonomyVerification){res.status(503).json({error:'Trust verification unavailable'});return;}
    const result=await decisionDeps.autonomyVerification.verify(companyId,req.userId,req.body);
    if(result.kind==='recorded'){res.json(result);return;}
    const status=result.kind==='invalid'?400:result.kind==='forbidden'?403:409;
    res.status(status).json({code:result.kind});
  }));

  // #931/#489: the owner grants a qualified Agent Team email scope more independence (at most 30 days or 50 emails,
  // owner decision 23 December 2026), or revokes it. The scope and the evidence digest come from the owner's card; the
  // service rechecks the live owner, the evidence and the ceiling in one transaction. Money is never grantable here.
  const grantScope = (companyId: string, body: unknown) => {
    const b = (body !== null && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(v) ? v : null);
    const domain = text(b.domain), action = text(b.action), risk = text(b.risk), policyRevision = text(b.policyRevision);
    return domain && action && risk && policyRevision ? { companyId, domain, action, risk, policyRevision } : null;
  };
  router.post('/autonomy-grant', scoped(async (req, res, companyId) => {
    res.set('Cache-Control', 'no-store');
    if (!req.userId) { res.status(401).json({ error: 'Authentication required' }); return; }
    if (!decisionDeps.autonomyGrants) { res.status(503).json({ error: 'Autonomy grants unavailable' }); return; }
    const scope = grantScope(companyId, req.body);
    if (!scope) { res.status(400).json({ code: 'invalid' }); return; }
    const result = await decisionDeps.autonomyGrants.grant(scope, req.userId, req.body);
    if (result.ok === true) { res.json({ grant: result.grant }); return; }
    const reason = result.reason;
    res.status(reason === 'invalid' ? 400 : 409).json({ code: reason });
  }));
  router.post('/autonomy-revoke', scoped(async (req, res, companyId) => {
    res.set('Cache-Control', 'no-store');
    if (!req.userId) { res.status(401).json({ error: 'Authentication required' }); return; }
    if (!decisionDeps.autonomyGrants) { res.status(503).json({ error: 'Autonomy grants unavailable' }); return; }
    const scope = grantScope(companyId, req.body);
    const grantId = (req.body as Record<string, unknown> | undefined)?.grantId;
    if (!scope || typeof grantId !== 'string') { res.status(400).json({ code: 'invalid' }); return; }
    const revoked = await decisionDeps.autonomyGrants.revoke(scope, req.userId, grantId);
    if (revoked) { res.json({ revoked: true }); return; }
    res.status(409).json({ code: 'not_revoked' });
  }));

  router.get('/team-limit', scoped(async (req, res, companyId) => {
    const team = decisionDeps.teamApprovals;
    if (!team) {
      res.status(503).json({ error: 'Team approvals are unavailable' });
      return;
    }
    if (!req.userId) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    try {
      res.json({ limit: await team.readLimit(companyId, req.userId) });
    } catch (error: unknown) {
      const code = teamErrorCode(error);
      if (!code) throw error;
      res.status(TEAM_ERROR_STATUS[code]).json({ error: TEAM_ERROR_TEXT[code], code });
    }
  }));

  router.put('/team-limit', scoped(async (req, res, companyId) => {
    const team = decisionDeps.teamApprovals;
    if (!team) {
      res.status(503).json({ error: 'Team approvals are unavailable' });
      return;
    }
    if (!req.userId) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const body: unknown = req.body;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: TEAM_ERROR_TEXT.invalid });
      return;
    }
    const extra = Object.keys(body).filter((key) => key !== 'ownerOnlyAboveCents' && key !== 'expectedRevision');
    if (extra.length > 0) {
      res.status(400).json({ error: `Only ownerOnlyAboveCents and expectedRevision can be sent; not allowed: ${extra.join(', ')}` });
      return;
    }
    const cents = (body as { ownerOnlyAboveCents?: unknown }).ownerOnlyAboveCents;
    const revision = (body as { expectedRevision?: unknown }).expectedRevision ?? null;
    if (typeof cents !== 'number' || !Number.isSafeInteger(cents) || cents < 0 || cents > 100_000_000_000) {
      res.status(400).json({ error: TEAM_ERROR_TEXT.invalid });
      return;
    }
    if (revision !== null && (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1)) {
      res.status(400).json({ error: 'expectedRevision must be a whole number from 1, or null for the first change' });
      return;
    }
    try {
      res.json({ limit: await team.setLimit(companyId, req.userId, cents, revision as number | null) });
    } catch (error: unknown) {
      const code = teamErrorCode(error);
      if (!code) throw error;
      res.status(TEAM_ERROR_STATUS[code]).json({ error: code === 'forbidden' ? 'Only the company owner can change this amount' : TEAM_ERROR_TEXT[code], code });
    }
  }));

  router.get('/rules', adminOnly, scoped(async (_req, res, companyId) => {
    res.json({ rules: await service.listRules(companyId) });
  }));

  router.post('/rules', adminOnly, scoped(async (req, res, companyId) => {
    const parsed = parseRuleInput(req.body);
    if (parsed.ok === false) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    try {
      const rule = await service.createRule(companyId, parsed.value);
      res.status(201).json({ rule });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        res.status(409).json({ error: 'A rule with this name already exists' });
        return;
      }
      throw error;
    }
  }));

  router.put('/rules/:ruleId', adminOnly, scoped(async (req, res, companyId) => {
    const ruleId = parseId(req.params.ruleId);
    if (!ruleId) {
      res.status(400).json({ error: 'Invalid rule id' });
      return;
    }
    const parsed = parseRuleInput(req.body);
    if (parsed.ok === false) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const rule = await service.updateRule(companyId, ruleId, parsed.value);
    if (!rule) {
      res.status(404).json({ error: 'Rule not found' });
      return;
    }
    res.json({ rule });
  }));

  router.delete('/rules/:ruleId', adminOnly, scoped(async (req, res, companyId) => {
    const ruleId = parseId(req.params.ruleId);
    if (!ruleId) {
      res.status(400).json({ error: 'Invalid rule id' });
      return;
    }
    const deleted = await service.deleteRule(companyId, ruleId);
    if (!deleted) {
      res.status(404).json({ error: 'Rule not found' });
      return;
    }
    res.status(204).end();
  }));

  router.get('/:id', approverRoles, scoped(async (req, res, companyId) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid approval id' });
      return;
    }
    const approval = await service.getApproval(companyId, id);
    if (!approval) {
      res.status(404).json({ error: 'Approval not found' });
      return;
    }
    res.json({ approval });
  }));

  for (const decision of ['approve', 'reject'] as const) {
    router.post(`/:id/${decision}`, approverRoles, scoped(async (req, res, companyId) => {
      const transactionsFor = decisionDeps.transactionsFor;
      if (!transactionsFor) {
        res.status(503).json({ error: 'Approval decisions are unavailable' });
        return;
      }
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid approval id' });
        return;
      }
      if (!req.userId) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      const reason = req.body?.reason;
      if (reason !== undefined && (typeof reason !== 'string' || reason.length > 500)) {
        res.status(400).json({ error: 'reason must be a string up to 500 chars' });
        return;
      }
      const existing = await service.getApproval(companyId, id);
      if (!existing) {
        res.status(404).json({ error: 'Approval not found' });
        return;
      }
      const messageId = linkedMessageId(existing.params);
      if (!messageId) {
        res.status(409).json({ error: 'Approval is not linked to a message' });
        return;
      }
      const decidedBy = `dashboard:${req.userId}`;
      const result = await applyApprovalDecision(
        { transactions: transactionsFor(companyId), afterCommit: publishDecision(service, { decidedBy, approvalAction: existing.action }) },
        {
          companyId,
          approvalId: id,
          messageId,
          decision: decision === 'approve' ? 'approved' : 'rejected',
          decidedBy,
          reason,
        }
      );
      if (result.kind === 'applied') {
        res.json({ approval: await service.getApproval(companyId, id) });
        return;
      }
      if (result.kind === 'message_not_awaiting') {
        res.status(409).json({ error: 'Message is no longer awaiting approval' });
        return;
      }
      const current = await service.getApproval(companyId, id);
      if (!current) {
        res.status(404).json({ error: 'Approval not found' });
        return;
      }
      res.status(409).json({ error: 'Approval is no longer pending', status: current.status });
    }));
  }

  // Agent Team requests (issue 489): the owner or an admin decides; above the company's amount only the owner approves.
  // No global role check here: the live company membership is checked in the same transaction as the write.
  for (const decision of ['approve', 'reject'] as const) {
    router.post(`/:id/team-${decision}`, scoped(async (req, res, companyId) => {
      const team = decisionDeps.teamApprovals;
      if (!team) {
        res.status(503).json({ error: 'Team approvals are unavailable' });
        return;
      }
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid approval id' });
        return;
      }
      if (!req.userId) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      const reason = req.body?.reason;
      if (reason !== undefined && (typeof reason !== 'string' || reason.length > 500)) {
        res.status(400).json({ error: 'reason must be a string up to 500 chars' });
        return;
      }
      const result = await team.decide({
        companyId,
        approvalId: id,
        actorUserId: req.userId,
        decision: decision === 'approve' ? 'approved' : 'rejected',
        reason,
      });
      switch (result.kind) {
        case 'decided': {
          const decidedBy = `dashboard:${req.userId}`;
          await publishDecision(service, { decidedBy, approvalAction: result.action })({
            companyId,
            approvalId: result.approvalId,
            decision: result.status,
          });
          res.json({ approval: await service.getApproval(companyId, id) });
          return;
        }
        case 'not_found':
          res.status(404).json({ error: 'Approval not found', code: 'not_found' });
          return;
        case 'not_team':
          res.status(409).json({ error: 'Approval is not an Agent Team request', code: 'not_team' });
          return;
        case 'not_pending':
          res.status(409).json({ error: 'Approval is no longer pending', code: 'not_pending', status: result.status });
          return;
        case 'owner_required':
          res.status(403).json({ error: 'Only the company owner can approve this amount', code: 'owner_required' });
          return;
        default:
          res.status(403).json({ error: TEAM_ERROR_TEXT.forbidden, code: 'forbidden' });
      }
    }));
  }

  router.post('/:id/revoke', approverRoles, scoped(async (req, res, companyId) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid approval id' });
      return;
    }
    if (!req.userId) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const reason = req.body?.reason;
    if (reason !== undefined && (typeof reason !== 'string' || reason.length > 500)) {
      res.status(400).json({ error: 'reason must be a string up to 500 chars' });
      return;
    }
    const result = await service.revokeApproval(companyId, id, `dashboard:${req.userId}`, reason);
    if (result.kind === 'ok') {
      res.json({ approval: result.approval });
      return;
    }
    if (result.kind === 'not_found') {
      res.status(404).json({ error: 'Approval not found' });
      return;
    }
    res.status(409).json({ error: result.error, status: result.status, executed: result.executed });
  }));

  router.post('/:id/resubmit', approverRoles, scoped(async (req, res, companyId) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid approval id' });
      return;
    }
    if (!req.userId) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const body: unknown = req.body;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Body must be an object with params' });
      return;
    }
    // Any other field (action, companyId, requestedBy, agentId, status...) is refused, not ignored.
    const extra = Object.keys(body).filter((key) => !RESUBMIT_FIELDS.includes(key));
    if (extra.length > 0) {
      res.status(400).json({ error: `Only params can be edited; not allowed: ${extra.join(', ')}` });
      return;
    }
    const params = (body as { params?: unknown }).params;
    if (params === null || typeof params !== 'object' || Array.isArray(params)) {
      res.status(400).json({ error: 'params must be an object' });
      return;
    }
    const result = await service.resubmitApproval(companyId, id, params as Record<string, unknown>, req.userId);
    if (result.kind === 'ok') {
      res.status(201).json({ approval: result.approval });
      return;
    }
    if (result.kind === 'not_found') {
      res.status(404).json({ error: 'Approval not found' });
      return;
    }
    res.status(409).json({ error: result.error, status: result.status, executed: result.executed });
  }));

  router.post('/:id/executed', executorRoles, scoped(async (req, res, companyId) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid approval id' });
      return;
    }
    const approval = await service.markExecuted(companyId, id, req.userId ?? null);
    if (approval) {
      res.json({ approval });
      return;
    }
    const current = await service.getApproval(companyId, id);
    if (!current) {
      res.status(404).json({ error: 'Approval not found' });
      return;
    }
    res.status(409).json({ error: 'Approval is not approved or was already executed', status: current.status });
  }));

  return router;
}
