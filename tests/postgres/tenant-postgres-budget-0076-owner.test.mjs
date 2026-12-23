import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { createScratchDatabase, enabled, ensureRestrictedRole } from "./support/tenancy-migration-chain.mjs";
import { ownerSafeBudgetPool0076 } from "../../scripts/migration-0076-force-rls.mjs";

const original = readFileSync(new URL("../../migrations/0076_workforce_model_budget_pool.sql", import.meta.url), "utf8");
test("0076 replay refuses changed journal bytes", () => assert.throws(() => ownerSafeBudgetPool0076(original + "\n"), /journal SQL/));
test("0076 uses a locked owner-only transaction and restores forced RLS on success and failure", { skip: !enabled }, async () => {
  const scratch = await createScratchDatabase();
  const client = new pg.Client({ connectionString: scratch.url });
  const role = "budget_owner_" + randomUUID().replaceAll("-", "");
  await client.connect();
  try {
    await ensureRestrictedRole(client);
    await client.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
      GRANT USAGE, CREATE ON SCHEMA public TO ${role};
      GRANT USAGE ON SCHEMA public TO desk_app;
      CREATE TABLE public.workforce_model_budget(company_id uuid, budget_day date, run_id text);
      INSERT INTO public.workforce_model_budget VALUES
      ('11111111-1111-4111-8111-111111111111','2026-01-01','smart-task-setup:one'),
      ('22222222-2222-4222-8222-222222222222','2026-01-01','assistant:two');
      ALTER TABLE public.workforce_model_budget OWNER TO ${role};
      ALTER TABLE public.workforce_model_budget ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.workforce_model_budget FORCE ROW LEVEL SECURITY;
      CREATE POLICY tenant ON public.workforce_model_budget FOR ALL TO desk_app
        USING (company_id::text = current_setting('app.company_id',true))
        WITH CHECK (company_id::text = current_setting('app.company_id',true));
      GRANT SELECT ON public.workforce_model_budget TO desk_app;
      SET ROLE ${role};`);
    await assert.rejects(client.query(original), /row-level security/);
    await client.query("ROLLBACK");
    await client.query("RESET ROLE");
    const inspect = async () => (await client.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='public.workforce_model_budget'::regclass")).rows[0];
    assert.deepEqual(await inspect(), { relrowsecurity: true, relforcerowsecurity: true });
    assert.equal((await client.query("SELECT count(*)::int AS count FROM public.workforce_model_budget")).rows[0].count, 2);
    await client.query(`SET ROLE ${role}`);
    await client.query(ownerSafeBudgetPool0076(original));
    await client.query(ownerSafeBudgetPool0076(original)); // idempotent replay
    await client.query("RESET ROLE");
    assert.deepEqual(await inspect(), { relrowsecurity: true, relforcerowsecurity: true });
    assert.deepEqual((await client.query("SELECT pool,funding_mode FROM public.workforce_model_budget ORDER BY run_id")).rows,
      [{pool:"assistant",funding_mode:"legacy"},{pool:"smart_task",funding_mode:"legacy"}]);
    await client.query("SET ROLE desk_app; SELECT set_config('app.company_id','11111111-1111-4111-8111-111111111111',false)");
    assert.equal((await client.query("SELECT count(*)::int AS count FROM public.workforce_model_budget")).rows[0].count, 1);
    await client.query("RESET ROLE");
    // Force a mid-migration constraint failure after the temporary owner exception.
    await client.query("ALTER TABLE public.workforce_model_budget DROP CONSTRAINT workforce_model_budget_pool_check; UPDATE public.workforce_model_budget SET pool='invalid' WHERE run_id='assistant:two'");
    await client.query(`SET ROLE ${role}`);
    await assert.rejects(client.query(ownerSafeBudgetPool0076(original)), /check constraint/);
    await client.query("ROLLBACK; RESET ROLE");
    assert.deepEqual(await inspect(), { relrowsecurity: true, relforcerowsecurity: true });
    assert.equal((await client.query("SELECT count(*)::int AS count FROM public.workforce_model_budget")).rows[0].count, 2);
  } finally {
    await client.query("ROLLBACK; RESET ROLE").catch(() => {});
    await client.query("DROP TABLE IF EXISTS public.workforce_model_budget").catch(() => {});
    await client.query(`REVOKE USAGE, CREATE ON SCHEMA public FROM ${role}; DROP ROLE IF EXISTS ${role}`).catch(() => {});
    await client.end();
    await scratch.drop();
  }
});
