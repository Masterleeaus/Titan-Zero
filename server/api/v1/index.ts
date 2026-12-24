/** Mounts the internal API v1 (#1407): every resource, and the OpenAPI document for signed-in callers. */
import type { Express, RequestHandler } from 'express';
import { pool } from '../../db';
import { authenticateToken } from '../../middleware/auth';
import { withTenant, type TenantPool } from '../../infrastructure/database/tenant-context.ts';
import { logger } from '../../utils/logger';
import { businessHasPaidPlan } from '../../modules/business/paid-plan.ts';
import { API_V1_PREFIX, mountV1Routes, type V1Deps } from './kernel.ts';
import { buildOpenApi } from './openapi.ts';
import { createV1RateLimit } from './rate-limit.ts';
import { V1_ROUTES } from './routes.ts';
import { mountV1QuoteHold } from './quote-hold.ts';
import { nativeV1ActorOnly } from './native-auth.ts';

export { V1_ROUTES };
export const API_V1_OPENAPI_PATH = `${API_V1_PREFIX}/openapi.json`;

export function registerApiV1(app: Express, overrides: Partial<V1Deps> = {}): void {
  const deps: V1Deps = {
    transact: (companyId, work) => withTenant(pool as unknown as TenantPool, companyId, work),
    authenticate: authenticateToken as RequestHandler,
    rateLimit: createV1RateLimit({ perMinute: 120 }),
    paidPlan: businessHasPaidPlan,
    log: error => logger.error('[API v1] request failed', error),
    ...overrides,
  };
  // Reject any pre-populated optional legacy actor before native auth on every v1 path.
  app.use(API_V1_PREFIX, nativeV1ActorOnly);
  const document = buildOpenApi(V1_ROUTES);
  app.get(API_V1_OPENAPI_PATH, deps.authenticate, (_req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json(document); });
  mountV1QuoteHold(app, deps);
  mountV1Routes(app, V1_ROUTES, deps);
}
