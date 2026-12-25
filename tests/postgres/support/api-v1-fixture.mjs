// Shared mounted fixture for the internal API v1 scenarios (#1407): disposable database, two businesses
// (Alpha with owner, admin and member; Beta with owner), real JWTs and the real v1 mount.
import { randomBytes } from 'node:crypto';
import express from 'express';
import pg from 'pg';
import { createScratchDatabase, enabled, ensureRestrictedRole, readMigration } from './tenancy-migration-chain.mjs';

export const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
export async function startApiV1({ visitReceipts = false, bookingReads = false, staffHours = false, heldRoutes = null } = {}) {
  if (!enabled) throw Error('Disposable PostgreSQL opt-in required');
  const scratch = await createScratchDatabase(), db = new pg.Client({ connectionString: scratch.url });
  let server, pool, authPool;
  const close = async () => {
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
    await pool?.end().catch(() => {}); await authPool?.end?.().catch(() => {});
    await db.end().catch(() => {}); await scratch.drop();
  };
  try {
    await db.connect();
    await ensureRestrictedRole(db);
    await db.query(`CREATE TABLE users(id varchar PRIMARY KEY,name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true,is_deleted boolean NOT NULL DEFAULT false);
      CREATE TABLE audit_logs(id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,user_id varchar REFERENCES users(id),company_id uuid,
      action text NOT NULL,resource_type text,resource_id varchar,metadata jsonb,severity text NOT NULL DEFAULT 'info',created_at timestamp NOT NULL DEFAULT now());`);
    for (const m of ['0010c_chatbot', '0014_workforce_tool_tables', '0017_user_company_memberships', '0030_tzfd_site_connections', '0041_company_invitations', '0041a_company_registry', '0044_clients_properties', '0044a_audit_company_scope', '0046_business_services', '0047_quote_job_foundation', '0048_service_invoices', '0079_service_invoice_payment_evidence', '0049_job_visits', '0050_business_api_authority', '0099_api_v1_customer_idempotency_receipts'])
      await db.query(readMigration(m));
    if (bookingReads || staffHours) for (const m of ['0052_chatbot_booking_tables','0053_chatbot_booking_service_link','0056_chatbot_booking_staff_hours','0086_booking_calendar_settings','0088_booking_series']) await db.query(readMigration(m));
    // Staff hours carry an immutable generation for safe owner edits (#630).
    if (staffHours) await db.query(readMigration('0063_staff_hours_generation'));
    if (visitReceipts) {
      await db.query(readMigration("0068_workforce_competency"));
      const receiptUp=readMigration("0100_api_v1_visit_creation_receipts");
      await db.query(receiptUp);
      await db.query(readMigration("0100_api_v1_visit_creation_receipts","down"));
      await db.query(receiptUp);
      await db.query(receiptUp); // idempotent safe-runner reapplication
    }
    await db.query("INSERT INTO companies(id,name) VALUES($1,'Alpha'),($2,'Beta')", [A, B]);
    await db.query("INSERT INTO users(id) VALUES('a-owner'),('b-owner'),('a-admin'),('a-member')");
    await db.query(`INSERT INTO user_company_memberships(user_id,company_id,role) VALUES('a-owner',$1,'owner'),('b-owner',$2,'owner'),('a-admin',$1,'admin'),('a-member',$1,'member')`, [A, B]);
    process.env.DATABASE_URL = scratch.url;
    delete process.env.AUTH_DATABASE_URL; delete process.env.AUTH_SECRETS_ISOLATED;
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.DESK_APP_DB_ROLE = 'desk_app';
    const database = await import('../../../server/db.ts');
    pool = database.pool; authPool = database.authPool;
    const { generateShortAccessToken } = await import('../../../server/middleware/auth.ts');
    const { registerApiV1 } = await import('../../../server/api/v1/index.ts');
    const { createV1RateLimit } = await import('../../../server/api/v1/rate-limit.ts');
    const app = express(); app.use(express.json());
    registerApiV1(app, { rateLimit: createV1RateLimit({ perMinute: 1000 }) });
    // Test-only: a held resource (not in V1_ROUTES, not in OpenAPI) mounted behind the same native auth guard.
    if (heldRoutes) {
      const { mountV1Routes } = await import('../../../server/api/v1/kernel.ts');
      const { withTenant } = await import('../../../server/infrastructure/database/tenant-context.ts');
      const { authenticateToken } = await import('../../../server/middleware/auth.ts');
      const { businessHasPaidPlan } = await import('../../../server/modules/business/paid-plan.ts');
      mountV1Routes(app, await heldRoutes(), { transact: (companyId, work) => withTenant(pool, companyId, work), authenticate: authenticateToken,
        rateLimit: createV1RateLimit({ perMinute: 1000 }), paidPlan: businessHasPaidPlan, log: () => {} });
    }
    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    const token = (user, company) => generateShortAccessToken(user, 'admin', company);
    const call = async (method, path, auth, body, headers = {}) => {
      const res = await fetch(base + path, { method, headers: { ...(auth ? { authorization: 'Bearer ' + auth } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
    };
    return { db, call, token, owner: token('a-owner', A), admin: token('a-admin', A), member: token('a-member', A), other: token('b-owner', B), key: () => crypto.randomUUID(), close };
  } catch (error) { await close(); throw error; }
}
