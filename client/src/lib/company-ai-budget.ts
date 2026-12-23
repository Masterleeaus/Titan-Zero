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

export function checkedBudget(payload: unknown, expectedCompanyId: string): MonthlyAiBudget | null {
  if (!payload || typeof payload !== "object") throw new Error("Invalid budget response.");
  const data = payload as { companyId?: unknown; budget?: unknown };
  if (data.companyId !== expectedCompanyId) throw new Error("The company session changed.");
  if (data.budget === null) return null;
  if (!data.budget || typeof data.budget !== "object") throw new Error("Invalid budget response.");
  const budget = data.budget as Record<string, unknown>;
  const { companyMonthlyTokens, companyMonthlyAudMicros, revision } = budget;
  if (!positive(revision) || revision > 2147483647 ||
      (companyMonthlyTokens === undefined && companyMonthlyAudMicros === undefined) ||
      (companyMonthlyTokens !== undefined && !positive(companyMonthlyTokens)) ||
      (companyMonthlyAudMicros !== undefined && !positive(companyMonthlyAudMicros))) throw new Error("Invalid budget response.");
  return {
    companyMonthlyTokens: positive(companyMonthlyTokens) ? companyMonthlyTokens : undefined,
    companyMonthlyAudMicros: positive(companyMonthlyAudMicros) ? companyMonthlyAudMicros : undefined,
    revision,
  };
}
