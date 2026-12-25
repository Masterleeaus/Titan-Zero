/**
 * Bridge HTTP routes (#359).
 *
 * The one public address, POST /api/bridge/:companyId/:bridgeId, is in inbound-route.ts. Everything here is
 * admin only, with the company taken from the verified session: create a bridge (the secret
 * is shown once), list bridges (never the secret), remove a bridge, and read the lead inbox.
 */
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { isCompanyId } from '../../infrastructure/database/tenant-context.ts';
import type { BridgeRequest, BridgeResponse } from './inbound.ts';
import { BridgeLimitError, validateNewBridge, type BridgeStore } from './bridge-store.ts';
import { LeadProgressionError } from '../leads/lead-progression.mjs';
import type { LeadInboxStore } from '../leads/intake-lead-store.ts';

export interface BridgeRouteDeps {
  handler: { handle(req: BridgeRequest): Promise<BridgeResponse> };
  /** Routes the handler's bridge lookup to the right company. */
  forCompany<T>(companyId: string, run: () => Promise<T>): Promise<T>;
  store: BridgeStore;
  leads: LeadInboxStore;
  knownActions(connectorId: string): readonly string[] | null;
  audit?(entry: { companyId: string; actorId: string | null; change: 'created' | 'removed'; bridgeId: string }): void;
}

export interface BridgeRouteGuards {
  authenticate: RequestHandler;
  requireAdmin: RequestHandler;
  requireCompanyScope: RequestHandler;
}

type UserRequest = Request & { user?: { id?: unknown; userId?: unknown } };

function actorOf(req: Request): string | null {
  const user = (req as UserRequest).user;
  const id = user?.id ?? user?.userId;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null;
}

/** The company comes only from the verified session (res.locals.companyId), never from the body or path. */
function scope(_req: Request, res: Response): string | null {
  const companyId = res.locals?.companyId;
  if (!isCompanyId(companyId)) {
    res.status(403).json({ error: 'company_scope_required' });
    return null;
  }
  return companyId;
}

export function createBridgeRouter(deps: BridgeRouteDeps, guards: BridgeRouteGuards): Router {
  const router = Router();

  router.get('/api/connectors/bridges', guards.authenticate, guards.requireAdmin, guards.requireCompanyScope, async (req: Request, res: Response) => {
    const companyId = scope(req, res);
    if (!companyId) return;
    try {
      return res.json({ bridges: await deps.store.list(companyId) });
    } catch {
      return res.status(503).json({ error: 'Bridges are not available right now.' });
    }
  });

  router.post('/api/connectors/bridges', guards.authenticate, guards.requireAdmin, guards.requireCompanyScope, async (req: Request, res: Response) => {
    const companyId = scope(req, res);
    if (!companyId) return;
    const checked = validateNewBridge(req.body, deps.knownActions);
    if (checked.ok === false) return res.status(400).json({ error: 'invalid_bridge', errors: checked.errors });
    try {
      const actorId = actorOf(req);
      const created = await deps.store.create(companyId, checked.value, actorId);
      deps.audit?.({ companyId, actorId, change: 'created', bridgeId: created.bridge.bridgeId });
      res.setHeader('Cache-Control', 'no-store');
      // The secret is returned this once and never again.
      return res.status(201).json({ bridge: created.bridge, secret: created.secret, address: `/api/bridge/${companyId}/${created.bridge.bridgeId}` });
    } catch (error) {
      if (error instanceof BridgeLimitError) return res.status(409).json({ error: 'bridge_limit_reached' });
      return res.status(503).json({ error: 'Bridges are not available right now.' });
    }
  });

  router.delete('/api/connectors/bridges/:bridgeId', guards.authenticate, guards.requireAdmin, guards.requireCompanyScope, async (req: Request, res: Response) => {
    const companyId = scope(req, res);
    if (!companyId) return;
    try {
      const removed = await deps.store.remove(companyId, req.params.bridgeId);
      if (!removed) return res.status(404).json({ error: 'not_found' });
      deps.audit?.({ companyId, actorId: actorOf(req), change: 'removed', bridgeId: req.params.bridgeId });
      return res.status(204).end();
    } catch {
      return res.status(503).json({ error: 'Bridges are not available right now.' });
    }
  });

  // Native production adapter checks current company membership inside its transaction.
  // Preserve the old admin guard only for legacy/test adapters without this contract.
  const leadReadGuards = deps.leads.listForActor ? [guards.authenticate, guards.requireCompanyScope] : [guards.authenticate, guards.requireAdmin, guards.requireCompanyScope];
  router.get('/api/connectors/lead-inbox', ...leadReadGuards, async (req: Request, res: Response) => {
    const companyId = scope(req, res);
    if (!companyId) return;
    const limit = Number.parseInt(String(req.query.limit ?? '50'), 10);
    const exact = req.query.lead_id;
    try {
      res.setHeader('Cache-Control', 'no-store');
      const count = Number.isFinite(limit) ? limit : 50;
      const actorId = actorOf(req);
      if (exact !== undefined) {
        if (typeof exact !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(exact)) return res.status(400).json({ error: 'invalid_lead_id' });
        if (!actorId) return res.status(401).json({ error: 'authentication_required' });
        if (!deps.leads.listForActor || !deps.leads.findForActor) return res.status(503).json({ error: 'lead_lookup_unavailable' });
        const found = await deps.leads.findForActor(companyId, actorId, exact.toLowerCase());
        return res.json({ leads: found ? [found] : [] });
      }
      if (deps.leads.listForActor) {
        if (!actorId) return res.status(401).json({ error: 'authentication_required' });
        return res.json({ leads: await deps.leads.listForActor(companyId, actorId, count) });
      }
      return res.json({ leads: await deps.leads.list(companyId, count) });
    } catch (error) {
      if (error instanceof LeadProgressionError && error.code === 'forbidden') return res.status(403).json({ error: 'forbidden' });
      return res.status(503).json({ error: 'The lead inbox is not available right now.' });
    }
  });

  router.post('/api/connectors/lead-inbox/:leadId/transition', guards.authenticate, guards.requireCompanyScope, async (req: Request, res: Response) => {
    const companyId = scope(req, res);
    if (!companyId) return;
    res.setHeader('Cache-Control', 'no-store');
    const actorId = actorOf(req);
    if (!actorId) return res.status(401).json({ error: 'authentication_required' });
    if (!deps.leads.transition || !deps.leads.listForActor) return res.status(503).json({ error: 'lead_progression_unavailable' });
    try {
      return res.json({ transition: await deps.leads.transition(companyId, actorId, req.params.leadId, req.body) });
    } catch (error) {
      if (error instanceof LeadProgressionError) {
        const code = error.code;
        const status = code === 'forbidden' ? 403 : code === 'not_found' ? 404 : code === 'invalid_transition' ? 400 : code === 'progression_disabled' ? 503 : 409;
        return res.status(status).json({ error: code });
      }
      return res.status(503).json({ error: 'lead_progression_unavailable' });
    }
  });

  return router;
}
