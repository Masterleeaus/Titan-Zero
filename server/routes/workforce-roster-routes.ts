/**
 * Read route for the workforce roster.
 *
 *   GET /api/workforce/agents            the caller company's roster agents
 *   GET /api/workforce/agents/:agentId   one agent's detail: role, tier, permissions, state, work, results, errors
 *
 * The chain runs in this order: authenticate, requireCompanyScope, requireApprover, setScopedCompany.
 * requireApprover is passed in by the caller and must allow admin and manager only. Members are refused
 * with 403 before the roster is read.
 *
 * Company scope comes only from the verified session (req.user.companyId, through getCompanyScope),
 * copied to res.locals.companyId. Query, params, body and headers are never read for tenancy, so a
 * companyId sent by the client has no effect.
 *
 * Each item is a read-only projection: id, roleId, status, name, team and autonomy.
 * Permissions and channels stay out of this response.
 */
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { getCompanyScope } from '../middleware/company-scope.ts';
import type { AgentStatus, RosterAgent } from '../workforce/roster.ts';
import { projectMvpDelegationPreview } from '../workforce/runtime/delegation-preview.ts';
import type { AgentView } from '../workforce/runtime/agent-view.ts';
import { AGENT_ID } from '../workforce/runtime/agent-detail.ts';

export const WORKFORCE_AGENTS_PATH = '/api/workforce/agents';
export const WORKFORCE_AGENT_PATH = '/api/workforce/agents/:agentId';

/** A roster agent as this route reads it. `name` is optional because RosterAgent does not carry one yet. */
export type RosterAgentLike = Pick<RosterAgent, 'agentId' | 'roleId' | 'status'> & Partial<Pick<RosterAgent, 'teamId' | 'autonomy' | 'companyId' | 'permissions'>> & { readonly name?: string | null };

export interface WorkforceRosterDeps {
  /**
   * Lists the agents of one company. Only the company passed in is ever queried.
   * The caller wires this to listAgents(roster, companyId) from server/workforce/roster.ts.
   */
  listAgents?: (companyId: string) => Promise<readonly RosterAgentLike[]> | readonly RosterAgentLike[];
  /**
   * One agent's detail in one company, or null when that company has no such agent. The caller wires this to
   * loadAgentDetail (server/workforce/runtime/agent-detail.ts). Absent: the detail route returns 503.
   */
  getAgentDetail?: (companyId: string, agentId: string) => Promise<AgentView | null>;
}

export interface WorkforceRosterGuards {
  authenticate: RequestHandler;
  requireCompanyScope: RequestHandler;
  /** Admin or manager only. Passed in so the real role middleware is wired by the caller. */
  requireApprover: RequestHandler;
}

export interface WorkforceRosterItem {
  id: string;
  roleId: string;
  status: AgentStatus;
  name: string;
  teamId: string | null;
  autonomy: RosterAgent['autonomy'] | null;
}

/** Sets res.locals.companyId from the verified session company. Fails closed with 403 when absent. */
function setScopedCompany(req: Request, res: Response, next: NextFunction): void {
  try {
    res.locals.companyId = getCompanyScope(req);
  } catch {
    res.status(403).json({ error: 'Company scope required' });
    return;
  }
  next();
}

function toItem(agent: RosterAgentLike): WorkforceRosterItem {
  return {
    id: agent.agentId,
    roleId: agent.roleId,
    status: agent.status,
    teamId: agent.teamId ?? null,
    autonomy: agent.autonomy ?? null,
    // No display name exists on the roster yet, so the agent id is used when none is supplied.
    name: typeof agent.name === 'string' && agent.name.trim() !== '' ? agent.name : agent.agentId,
  };
}

export function createWorkforceRosterRouter(deps: WorkforceRosterDeps, guards: WorkforceRosterGuards): Router {
  const router = Router();
  const chain: RequestHandler[] = [guards.authenticate, guards.requireCompanyScope, guards.requireApprover, setScopedCompany];

  router.get(WORKFORCE_AGENTS_PATH, ...chain, async (_req: Request, res: Response, next: NextFunction) => {
    if (!deps.listAgents) {
      res.status(503).json({ error: 'dependency_not_configured', dependency: 'listAgents' });
      return;
    }
    const companyId = res.locals.companyId as string;
    try {
      const agents = await deps.listAgents(companyId);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ items: (agents ?? []).map(toItem) });
    } catch (error) {
      next(error);
    }
  });

  // Same chain as the list. The agent id is checked before any read; the company comes only from the session, so an
  // agent of another company reads as not found.
  router.get(WORKFORCE_AGENT_PATH, ...chain, async (req: Request, res: Response, next: NextFunction) => {
    if (!deps.getAgentDetail) {
      res.status(503).json({ error: 'dependency_not_configured', dependency: 'getAgentDetail' });
      return;
    }
    const agentId = typeof req.params.agentId === 'string' ? req.params.agentId : '';
    res.setHeader('Cache-Control', 'no-store');
    if (!AGENT_ID.test(agentId)) {
      res.status(404).json({ error: 'agent_not_found' });
      return;
    }
    try {
      const detail = await deps.getAgentDetail(res.locals.companyId as string, agentId);
      if (detail === null) {
        res.status(404).json({ error: 'agent_not_found' });
        return;
      }
      res.json(detail);
    } catch (error) {
      next(error);
    }
  });

  // Same trusted company/role boundary; only a staffing projection, never a handoff.
  router.get('/api/workforce/delegation-preview', ...chain, async (_req: Request, res: Response, next: NextFunction) => {
    if (!deps.listAgents) {
      res.status(503).json({error:'dependency_not_configured',dependency:'listAgents'});
      return;
    }
    const companyId=res.locals.companyId as string;
    try {
      const agents=await deps.listAgents(companyId);
      res.setHeader('Cache-Control','no-store');
      res.json(projectMvpDelegationPreview(companyId,agents));
    } catch(error) {
      next(error);
    }
  });
  return router;
}
