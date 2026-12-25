import type { TenantQueryClient } from '../../infrastructure/database/tenant-context.ts';
import type { ModelBudgetPort } from './model-provider.ts';

interface ModelBudgetBase {
  model: string;
  inputMicrosPerMillion: number;
  outputMicrosPerMillion: number;
  maxRunTokens: number;
  maxRunMicros: number;
  /** Workload attribution, never a separate commercial allowance. */
  pool: 'assistant' | 'team' | 'smart_task';
}

export type CommercialBudgetPolicy = Readonly<{
  funding: 'managed' | 'byok'; tier: 'assistant' | 'agent_team';
  priceCurrency: 'AUD'; priceRevision: string;
  companyMonthlyTokens?: number; companyMonthlyAudMicros: number; managedMonthlyAudMicros?: number;
}>;

export type ModelBudgetPolicy = ModelBudgetBase & ({
  commercial?: undefined;
  /** The legacy UTC window the period caps cover. */
  period: 'day' | 'month';
  maxPeriodTokens: number;
  maxPeriodMicros: number;
} | {
  commercial: CommercialBudgetPolicy;
  /** Read the authoritative grant and caps with this same locked, tenant-pinned transaction.
   * Policy mutation must use the same company lock. Null, errors and identity changes deny admission. */
  resolveCommercialUnderLock: (client: TenantQueryClient, companyId: string) => Promise<CommercialBudgetPolicy | null>;
});

export function createModelBudgetPort(
  companyId: string,
  transact: <T>(work: (client: TenantQueryClient) => Promise<T>) => Promise<T>,
  policy: ModelBudgetPolicy,
): ModelBudgetPort;
