// #710/#1089: persistent priced model reservations per allowance. No provider calls or runtime activation.
// transact(callback) MUST commit a fresh restricted tenant-pinned READ COMMITTED transaction
// before resolving, and roll back on error. Derive company and policy from trusted server state.
// All model callers for this company must share this authority; never double-charge recordTokens.
// Legacy policy.pool/period are retained for existing tests and migration only. Commercial policy
// uses the same company lock and ledger, with funding separated and pools used only for attribution.
// A commercial managed price must already be conservatively normalized to AUD, with a trusted price revision.
// This is not a credential selector or a mounted entitlement/FX implementation.
const POOLS = new Set(["assistant","team","smart_task"]);
const PERIODS = new Set(["day","month"]);
export function createModelBudgetPort(companyId, transact, policy) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const integer = (n, min = 0) => Number.isSafeInteger(n) && n >= min;
  const commercial = policy?.commercial;
  const optionalCap = n => n === undefined || integer(n,1);
  const hasCommercial = commercial !== undefined;
  const validCommercial = commercial => (commercial &&
    (commercial.funding === "managed" || commercial.funding === "byok") &&
    (commercial.tier === "assistant" || commercial.tier === "agent_team") &&
    (commercial.tier === "agent_team" || policy.pool !== "team") &&
    typeof commercial.priceCurrency === "string" && /^[A-Z]{3}$/.test(commercial.priceCurrency) &&
    optionalCap(commercial.companyMonthlyTokens) && optionalCap(commercial.companyMonthlyAudMicros) &&
    (commercial.companyMonthlyTokens !== undefined || commercial.companyMonthlyAudMicros !== undefined) &&
    (commercial.companyMonthlyAudMicros === undefined || commercial.priceCurrency === "AUD") &&
    (commercial.funding === "managed" ? integer(commercial.managedMonthlyAudMicros,1) && commercial.priceCurrency === "AUD" : commercial.managedMonthlyAudMicros === undefined) &&
    typeof commercial.priceRevision === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(commercial.priceRevision));
  const commercialValid = !hasCommercial || (validCommercial(commercial) && typeof policy.resolveCommercialUnderLock === "function");
  const outcomes = new Set(["success","rate_limited","unavailable","invalid_response","usage_exceeded","incomplete"]);
  if (typeof companyId !== "string" || !uuid.test(companyId) || typeof transact !== "function" || !policy ||
      typeof policy.model !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(policy.model) ||
      !integer(policy.inputMicrosPerMillion,1) || !integer(policy.outputMicrosPerMillion,1) ||
      !integer(policy.maxRunTokens,1) || !integer(policy.maxRunMicros,1) || !POOLS.has(policy.pool) || !commercialValid ||
      (!hasCommercial && (!PERIODS.has(policy.period) ||
      !integer(policy.maxPeriodTokens,1) || !integer(policy.maxPeriodMicros,1)))) throw new TypeError("invalid model budget configuration");
  const cfg = Object.freeze({...policy, ...(hasCommercial ? {commercial:Object.freeze({...commercial})} : {})});
  const funding = cfg.commercial?.funding;
  // No default allowances. Commercial callers must supply trusted explicit caps.
  const charge = (input, output) => (BigInt(input)*BigInt(cfg.inputMicrosPerMillion)+BigInt(output)*BigInt(cfg.outputMicrosPerMillion)+999999n)/1000000n;
  const decode = value => {
    if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value)) throw new Error("invalid persisted budget total");
    return BigInt(value);
  };
  const lock = async db => {
    const result = await db.query("SELECT current_setting('app.company_id',true) AS company_id,current_setting('transaction_isolation') AS isolation",[]);
    if (result.rows.length !== 1 || result.rows[0].company_id !== companyId || result.rows[0].isolation !== "read committed") throw new Error("tenant-pinned read committed transaction required");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,710))",[companyId]);
  };
  return Object.freeze({
    async reserve(request) {
      if (!request || request.companyId !== companyId || request.model !== cfg.model ||
          typeof request.runId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(request.runId) ||
          typeof request.callId !== "string" || !uuid.test(request.callId) ||
          ![1,2].includes(request.attempt) || !integer(request.maxInputTokens,1) || request.maxInputTokens > 12256 ||
          !integer(request.maxOutputTokens,1) || request.maxOutputTokens > 2048) return null;
      const {runId,callId,attempt,maxInputTokens,maxOutputTokens} = request;
      const key = [companyId,runId,callId,attempt];
      const tokens = BigInt(maxInputTokens)+BigInt(maxOutputTokens);
      const micros = charge(maxInputTokens,maxOutputTokens);
      const inserted = await transact(async db => {
        await lock(db);
        // Classify the reservation at lock acquisition, not transaction start.
        // A single UTC day is reused for the cap window and the INSERT, even if midnight passes before INSERT.
        const clock = await db.query("SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD') AS budget_day",[]);
        const day = clock.rows[0]?.budget_day;
        if (clock.rows.length !== 1 || typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
            !Number.isFinite(Date.parse(day + "T00:00:00Z")) || new Date(day + "T00:00:00Z").toISOString().slice(0,10) !== day) throw new Error("invalid UTC budget day");
        if (attempt === 2) {
          const retrySql = "SELECT 1 FROM public.workforce_model_budget WHERE company_id=$1 AND run_id=$2 AND call_id=$3 AND attempt=1 AND outcome='rate_limited' AND model=$4 AND max_input_tokens=$5 AND max_output_tokens=$6 AND pool=$7";
          const previous = await db.query(retrySql+(hasCommercial?" AND funding_mode=$8 AND price_currency=$9 AND price_revision=$10":" AND funding_mode='legacy'"),[companyId,runId,callId,cfg.model,maxInputTokens,maxOutputTokens,cfg.pool,...(hasCommercial?[funding,cfg.commercial.priceCurrency,cfg.commercial.priceRevision]:[])]);
          if (previous.rows.length !== 1) return false;
        }
        // The window opens on the sampled day (day) or the first of its UTC month (month) and ends on that day.
        let result;
        if (hasCommercial) {
          // The resolver must read authoritative policy through this same tenant transaction.
          // Owner cap writes must acquire the identical company lock before changing policy.
          // Never reserve against a stale snapshot, a revoked grant or different price/funding identity.
          let live;
          try { live = await cfg.resolveCommercialUnderLock(db, companyId); } catch { return false; }
          if (!validCommercial(live) || live.funding !== funding || live.tier !== cfg.commercial.tier ||
              live.priceCurrency !== cfg.commercial.priceCurrency || live.priceRevision !== cfg.commercial.priceRevision) return false;
          const from = day.slice(0,8) + "01";
          // One lock and UTC month across all funding modes and pools for the owner budget.
          // Unknown/non-AUD costs require reconciliation before applying an AUD cost cap.
          const sum = await db.query("SELECT COALESCE(SUM(accounted_tokens) FILTER (WHERE run_id=$2),0)::text AS run_tokens, COALESCE(SUM(accounted_micros) FILTER (WHERE run_id=$2 AND price_currency=$5),0)::text AS run_micros, COUNT(*) FILTER (WHERE run_id=$2 AND price_currency IS DISTINCT FROM $5)::text AS unresolved_run, COALESCE(SUM(accounted_tokens) FILTER (WHERE budget_day BETWEEN $4::date AND $3::date),0)::text AS month_tokens, COALESCE(SUM(accounted_micros) FILTER (WHERE price_currency='AUD' AND budget_day BETWEEN $4::date AND $3::date),0)::text AS month_aud_micros, COUNT(*) FILTER (WHERE price_currency IS DISTINCT FROM 'AUD' AND budget_day BETWEEN $4::date AND $3::date)::text AS unresolved_company, COALESCE(SUM(accounted_micros) FILTER (WHERE funding_mode='managed' AND price_currency='AUD' AND budget_day BETWEEN $4::date AND $3::date),0)::text AS managed_micros, COUNT(*) FILTER (WHERE (funding_mode='legacy' OR (funding_mode='managed' AND price_currency IS DISTINCT FROM 'AUD')) AND budget_day BETWEEN $4::date AND $3::date)::text AS unresolved FROM public.workforce_model_budget WHERE company_id=$1 AND (run_id=$2 OR budget_day BETWEEN $4::date AND $3::date)",[companyId,runId,day,from,cfg.commercial.priceCurrency]);
          if (sum.rows.length !== 1) throw new Error("missing commercial budget totals");
          const totals = sum.rows[0];
          // Both configured owner caps apply independently; funding switches cannot reset them.
          if (decode(totals.run_tokens)+tokens > BigInt(cfg.maxRunTokens)) return false;
          if (decode(totals.unresolved_run) !== 0n || decode(totals.run_micros)+micros > BigInt(cfg.maxRunMicros)) return false;
          if (live.companyMonthlyTokens !== undefined &&
              decode(totals.month_tokens)+tokens > BigInt(live.companyMonthlyTokens)) return false;
          if (live.companyMonthlyAudMicros !== undefined &&
              (decode(totals.unresolved_company) !== 0n || decode(totals.month_aud_micros)+micros > BigInt(live.companyMonthlyAudMicros))) return false;
          if (funding === "managed" && (decode(totals.unresolved) !== 0n ||
              decode(totals.managed_micros)+micros > BigInt(live.managedMonthlyAudMicros))) return false;
          result = await db.query("INSERT INTO public.workforce_model_budget(company_id,run_id,call_id,attempt,model,max_input_tokens,max_output_tokens,input_price_micros,output_price_micros,accounted_tokens,accounted_micros,budget_day,pool,funding_mode,price_currency,price_revision) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::date,$13,$14,$15,$16) ON CONFLICT(company_id,run_id,call_id,attempt) DO NOTHING RETURNING call_id",[...key,cfg.model,maxInputTokens,maxOutputTokens,String(cfg.inputMicrosPerMillion),String(cfg.outputMicrosPerMillion),String(tokens),String(micros),day,cfg.pool,funding,cfg.commercial.priceCurrency,cfg.commercial.priceRevision]);
        } else {
          const from = cfg.period === "month" ? day.slice(0,8) + "01" : day;
          const sum = await db.query("SELECT COALESCE(SUM(accounted_tokens) FILTER (WHERE run_id=$2),0)::text AS run_tokens, COALESCE(SUM(accounted_micros) FILTER (WHERE run_id=$2),0)::text AS run_micros, COALESCE(SUM(accounted_tokens) FILTER (WHERE pool=$5 AND budget_day BETWEEN $4::date AND $3::date),0)::text AS period_tokens, COALESCE(SUM(accounted_micros) FILTER (WHERE pool=$5 AND budget_day BETWEEN $4::date AND $3::date),0)::text AS period_micros FROM public.workforce_model_budget WHERE company_id=$1 AND (run_id=$2 OR (pool=$5 AND budget_day BETWEEN $4::date AND $3::date))",[companyId,runId,day,from,cfg.pool]);
          if (sum.rows.length !== 1) throw new Error("missing budget totals");
          const totals = sum.rows[0];
          if (decode(totals.run_tokens)+tokens > BigInt(cfg.maxRunTokens) || decode(totals.run_micros)+micros > BigInt(cfg.maxRunMicros) ||
              decode(totals.period_tokens)+tokens > BigInt(cfg.maxPeriodTokens) || decode(totals.period_micros)+micros > BigInt(cfg.maxPeriodMicros)) return false;
          result = await db.query("INSERT INTO public.workforce_model_budget(company_id,run_id,call_id,attempt,model,max_input_tokens,max_output_tokens,input_price_micros,output_price_micros,accounted_tokens,accounted_micros,budget_day,pool) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::date,$13) ON CONFLICT(company_id,run_id,call_id,attempt) DO NOTHING RETURNING call_id",[...key,cfg.model,maxInputTokens,maxOutputTokens,String(cfg.inputMicrosPerMillion),String(cfg.outputMicrosPerMillion),String(tokens),String(micros),day,cfg.pool]);
        }
        return result.rows.length === 1;
      });
      if (!inserted) return null;
      return Object.freeze({
        async settle(receipt) {
          if (!receipt || !outcomes.has(receipt.outcome)) throw new TypeError("invalid model receipt");
          const usage = receipt.usage;
          if (usage !== null && (!usage || !integer(usage.inputTokens) || !integer(usage.outputTokens) ||
              !integer(usage.totalTokens) || BigInt(usage.inputTokens)+BigInt(usage.outputTokens) !== BigInt(usage.totalTokens))) throw new TypeError("invalid model usage");
          if (receipt.outcome === "success" && (usage === null || usage.inputTokens > maxInputTokens || usage.outputTokens > maxOutputTokens)) throw new TypeError("invalid successful usage");
          const actualTokens = usage === null ? tokens : BigInt(usage.totalTokens);
          const actualMicros = usage === null ? micros : charge(usage.inputTokens,usage.outputTokens);
          // Even an unexpected provider overrun must remain charged; future reservations fail closed.
          await transact(async db => {
            await lock(db);
            const result = await db.query("UPDATE public.workforce_model_budget SET outcome=$5,actual_input_tokens=$6,actual_output_tokens=$7,accounted_tokens=$8,accounted_micros=$9,settled_at=now() WHERE company_id=$1 AND run_id=$2 AND call_id=$3 AND attempt=$4 AND outcome IS NULL RETURNING call_id",[...key,receipt.outcome,usage===null?null:String(usage.inputTokens),usage===null?null:String(usage.outputTokens),String(actualTokens),String(actualMicros)]);
            if (result.rows.length !== 1) throw new Error("reservation missing or already settled");
          });
        }
      });
    }
  });
}
