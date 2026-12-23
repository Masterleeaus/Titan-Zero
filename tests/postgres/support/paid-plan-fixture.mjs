// Minimal billing rows for disposable mounted scenarios: creating quotes and invoices needs a current paid plan
// (owner decision, 20 December 2026). Columns are the ones server/workforce/runtime/commercial-entitlement.ts reads.
// Disposable databases only; never a real billing schema.
export async function ensurePlanTables(db) {
  // Billing period columns are UTC timestamps without timezone; production grant
  // reader compares to clock_timestamp() AT TIME ZONE 'UTC'.
  await db.query("SET TIME ZONE 'UTC'");
  await db.query(`CREATE TABLE IF NOT EXISTS public.plans(
    id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text, name text NOT NULL,
    monthly_price numeric NOT NULL DEFAULT 0, yearly_price numeric, is_active boolean NOT NULL DEFAULT true, features jsonb);
   CREATE TABLE IF NOT EXISTS public.user_subscriptions(
    id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text, user_id varchar NOT NULL, company_id uuid, plan_id varchar NOT NULL,
    status text NOT NULL, current_period_start timestamp, current_period_end timestamp NOT NULL);`);
}

/** Give a company's owner a current paid subscription bound to that company. Returns the subscription id. */
export async function seedPaidPlan(db, companyId, ownerUserId, { tier = 'assistant', funding = 'byok', origin = 'native' } = {}) {
  await ensurePlanTables(db);
  const name = tier === 'assistant' ? 'Assistant' : 'Agent Teams';
  const monthlyPrice = tier === 'assistant' ? (funding === 'byok' ? 79 : 99) : (funding === 'byok' ? 199 : 249);
  const features = {titan_zero_commercial:{catalogue_version:'2026-12-19',tier,funding,origin,currency:'AUD'}};
  const plan = (await db.query('INSERT INTO public.plans(name,monthly_price,features) VALUES($1,$2,$3) RETURNING id', [name, monthlyPrice, features])).rows[0].id;
  return (await db.query(`INSERT INTO public.user_subscriptions(user_id,company_id,plan_id,status,current_period_start,current_period_end)
    VALUES($1,$2,$3,'active',now()-interval '1 day',now()+interval '30 days') RETURNING id`, [ownerUserId, companyId, plan])).rows[0].id;
}
