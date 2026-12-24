// Use integer micro-AUD, exactly as the canonical provider ledger and server store.
const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
export type MonthlyAiBudget = { companyMonthlyTokens?: number; companyMonthlyAudMicros?: number; revision: number };

export function parseBudgetInputs(tokens: string, dollars: string) {
  if (tokens && (tokens.length > 16 || !/^[1-9][0-9]*$/.test(tokens))) throw new Error("Enter a positive whole token count.");
  if (dollars && (dollars.length > 17 || !/^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/.test(dollars))) throw new Error("Enter a positive AUD amount with up to six decimal places.");
  const monthlyTokens = tokens ? Number(tokens) : null;
  const [whole, decimal = ""] = dollars.split(".");
  const micros = dollars ? Number(BigInt(whole) * 1000000n + BigInt(decimal.padEnd(6, "0"))) : null;
  if ((monthlyTokens === null && micros === null) ||
      (monthlyTokens !== null && !positive(monthlyTokens)) || (micros !== null && !positive(micros))) {
    throw new Error("Enter at least one positive cap within the supported range.");
  }
  return { companyMonthlyTokens: monthlyTokens, companyMonthlyAudMicros: micros };
}

export function formatBudgetAud(micros?: number): string {
  if (micros === undefined) return "";
  if (!positive(micros)) throw new Error("Invalid stored amount.");
  const n = BigInt(micros);
  return `${n / 1000000n}.${String(n % 1000000n).padStart(6, "0")}`;
}

export function checkedBudget(payload: unknown, expectedCompanyId: string, expectedActorId: string): MonthlyAiBudget | null {
  if (!payload || typeof payload !== "object") throw new Error("Invalid budget response.");
  const data = payload as { companyId?: unknown; actorId?: unknown; budget?: unknown };
  if (data.companyId !== expectedCompanyId || data.actorId !== expectedActorId) throw new Error("The company or user session changed.");
  if (data.budget === null) return null;
  if (!data.budget || typeof data.budget !== "object") throw new Error("Invalid budget response.");
  const budget = data.budget as Record<string, unknown>;
  const { companyMonthlyTokens, companyMonthlyAudMicros, revision } = budget;
  if (!positive(revision) || revision > 2147483647 ||
      (companyMonthlyTokens === undefined && companyMonthlyAudMicros === undefined) ||
      (companyMonthlyTokens !== undefined && !positive(companyMonthlyTokens)) ||
      (companyMonthlyAudMicros !== undefined && !positive(companyMonthlyAudMicros))) throw new Error("Invalid budget response.");
  return { companyMonthlyTokens: positive(companyMonthlyTokens) ? companyMonthlyTokens : undefined, companyMonthlyAudMicros: positive(companyMonthlyAudMicros) ? companyMonthlyAudMicros : undefined, revision };
}

/** A same-company response is not a save receipt unless it matches the exact
 * requested revision and normalized caps. A mismatch is uncertain; refetch
 * the authoritative state and require another explicit review before saving.
 */
export function checkedBudgetSave(
  payload: unknown, companyId: string, actorId: string,
  change: ReturnType<typeof parseBudgetInputs> & { expectedRevision: number | null },
): MonthlyAiBudget {
  const budget = checkedBudget(payload, companyId, actorId);
  if (!budget || budget.revision !== (change.expectedRevision ?? 0) + 1 ||
      (budget.companyMonthlyTokens ?? null) !== change.companyMonthlyTokens ||
      (budget.companyMonthlyAudMicros ?? null) !== change.companyMonthlyAudMicros) {
    throw new Error("The budget save could not be confirmed. Review the reloaded settings before trying again.");
  }
  return budget;
}

/** Accounted amounts are not a provider bill; retain exact decimal sums. */
export type MonthlyAiUsage = {
  day: string; budget: MonthlyAiBudget | null;
  accountedTokens: string; accountedAudMicros: string;
  unknownCurrencyAttempts: string; unobservedAttempts: string; pendingAttempts: string;
};
export function checkedMonthlyAiUsage(payload: unknown, companyId: string, actorId: string): MonthlyAiUsage {
  const budget = checkedBudget(payload, companyId, actorId);
  const data = payload as Record<string, unknown>;
  const day = data.day;
  if(typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    !Number.isFinite(Date.parse(day+"T00:00:00Z")) || new Date(day+"T00:00:00Z").toISOString().slice(0,10)!==day)
    throw new Error("Invalid usage date.");
  const decimal=(field:string):string=>{
    const value=data[field];
    if(typeof value!=="string" || !/^(0|[1-9][0-9]{0,79})$/.test(value))throw new Error("Invalid usage total.");
    return value;
  };
  const accountedTokens=decimal("accountedTokens"),accountedAudMicros=decimal("accountedAudMicros"),
    unknownCurrencyAttempts=decimal("unknownCurrencyAttempts"),unobservedAttempts=decimal("unobservedAttempts"),pendingAttempts=decimal("pendingAttempts");
  if(BigInt(pendingAttempts)>BigInt(unobservedAttempts))throw new Error("Invalid reservation summary.");
  return {day,budget,accountedTokens,accountedAudMicros,unknownCurrencyAttempts,unobservedAttempts,pendingAttempts};
}
export function monthlyAiRemaining(cap:number|undefined, accounted:string, unresolved=false):bigint|null {
  if(cap===undefined || unresolved)return null;
  const balance=BigInt(cap)-BigInt(accounted);
  return balance>0n?balance:0n;
}
export function formatAccountedAud(micros:string|bigint):string {
  const n=BigInt(micros);
  if(n<0n)throw new Error("Invalid usage amount.");
  return `${(n/1000000n).toString()}.${String(n%1000000n).padStart(6,"0")}`;
}
