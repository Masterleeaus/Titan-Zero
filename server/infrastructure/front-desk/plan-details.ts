/** Paid plan details for the Front Desk plugin's signed plan reply (#1014, plugin #558/#584).
 *
 * The plugin shows "Your plan" from these keys of a verified tzfd-entitlements/1 reply
 * (plugin includes/class-tzsem-plan-summary.php):
 *   key_mode      'managed' | 'own_key'                  how the AI is paid for
 *   renews_at     Unix seconds                           only while the subscription will renew
 *   addons        list of {id, label}                    none are sold yet, so always an empty list
 *   usage         list of {label, used, limit|null}      this UTC month, from the one priced ledger
 *   usage_period  'YYYY-MM'
 * They go only on a paid reply, after the unchanged contract/site/plan_level, so older plugins keep working.
 * Usage lines:
 *   - Titan-managed AI in A$ cents against the business's managed ceiling (managed plans only, when one is set);
 *   - the owner's own monthly limits (A$ cents and/or tokens), when the owner set them.
 * Read-only: no reservation, no provider call. Any failure leaves the details out rather than guessing; the plan
 * level itself is never held back by them.
 */
import { managedMonthlyAllowanceAudMicros, type CommercialGrant, type CommercialTier } from '../../workforce/runtime/commercial-entitlement.ts';
import { readCompanyAiBudget } from '../../workforce/runtime/company-ai-budget.ts';
import type { TenantQueryClient } from '../database/tenant-context.ts';

export type UsageLine = Readonly<{ label: string; used: number; limit: number | null }>;
export type PlanDetails = Readonly<{
  key_mode: 'managed' | 'own_key';
  renews_at?: number;
  addons: readonly Readonly<{ id: string; label: string }>[];
  usage: readonly UsageLine[];
  usage_period: string;
}>;

export interface OwnerQuery {
  query(text: string, values: readonly unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}
export type InCompanyTenant = <T>(companyId: string, fn: (db: TenantQueryClient) => Promise<T>) => Promise<T>;

const MICROS_PER_CENT = 10_000n;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Positive whole micros from an env setting (WORKFORCE_MANAGED_*_MONTH_AUD_MICROS); undefined when unset or invalid. */
export function readCeiling(raw: string | undefined): number | undefined {
  if (typeof raw !== 'string' || !/^[1-9][0-9]{0,15}$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** The managed ceilings the priced runtime uses (commercial-runtime-config.ts reads the same two settings). */
export function managedCeilingsFromEnv(env: Readonly<Record<string, string | undefined>>): Partial<Record<CommercialTier, number>> {
  const out: Partial<Record<CommercialTier, number>> = {};
  const assistant = readCeiling(env.WORKFORCE_MANAGED_ASSISTANT_MONTH_AUD_MICROS);
  const team = readCeiling(env.WORKFORCE_MANAGED_TEAM_MONTH_AUD_MICROS);
  if (assistant !== undefined) out.assistant = assistant;
  if (team !== undefined) out.agent_team = team;
  return out;
}

function toBigInt(value: unknown): bigint | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^[0-9]{1,40}$/.test(value)) return BigInt(value);
  return null;
}
/** A non-negative count the plugin accepts (a PHP int), capped so it never overflows. */
function count(value: bigint): number {
  return value > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(value);
}
const centsUp = (micros: bigint): number => count((micros + MICROS_PER_CENT - 1n) / MICROS_PER_CENT);
const centsDown = (micros: bigint): number => count(micros / MICROS_PER_CENT);

function utcMonth(now: Date): { period: string; from: string; to: string } {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  return { period: `${y}-${m}`, from: `${y}-${m}-01`, to: now.toISOString().slice(0, 10) };
}

export const SUBSCRIPTION_RENEWAL_SQL = `SELECT current_period_end, cancel_at_period_end, status
  FROM public.user_subscriptions WHERE id = $1 AND company_id = $2::uuid`;

export const MONTH_USAGE_SQL = `SELECT
  COALESCE(SUM(accounted_micros) FILTER (WHERE funding_mode = 'managed' AND price_currency = 'AUD'), 0)::text AS managed_micros,
  COALESCE(SUM(accounted_micros) FILTER (WHERE price_currency = 'AUD'), 0)::text AS aud_micros,
  COALESCE(SUM(accounted_tokens), 0)::text AS tokens
  FROM public.workforce_model_budget
 WHERE company_id = $1::uuid AND budget_day BETWEEN $2::date AND $3::date`;

export function createPlanDetailsReader(deps: {
  owner: OwnerQuery;
  inTenant: InCompanyTenant;
  managedCeilings: Readonly<Partial<Record<CommercialTier, number>>>;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());
  return async (companyId: string, grant: CommercialGrant | null): Promise<PlanDetails | null> => {
    if (!grant || typeof companyId !== 'string' || !UUID.test(companyId) || grant.companyId !== companyId.toLowerCase()) return null;
    try {
      const at = now();
      if (!(at instanceof Date) || !Number.isFinite(at.getTime())) return null;
      const month = utcMonth(at);
      const keyMode = grant.funding === 'managed' ? 'managed' : 'own_key';

      let renewsAt: number | undefined;
      const sub = (await deps.owner.query(SUBSCRIPTION_RENEWAL_SQL, [grant.subscriptionId, companyId])).rows[0];
      const end = sub?.current_period_end instanceof Date ? sub.current_period_end.getTime() : NaN;
      if (sub && sub.status === 'active' && sub.cancel_at_period_end !== true && Number.isFinite(end) && end > at.getTime()) {
        renewsAt = Math.floor(end / 1000);
      }

      const usage = await deps.inTenant(companyId, async (db) => {
        const totals = (await db.query<Record<string, unknown>>(MONTH_USAGE_SQL, [companyId, month.from, month.to])).rows[0];
        const managed = toBigInt(totals?.managed_micros), aud = toBigInt(totals?.aud_micros), tokens = toBigInt(totals?.tokens);
        if (managed === null || aud === null || tokens === null) throw Error('Invalid usage totals');
        const budget = await readCompanyAiBudget(db, companyId);
        const lines: UsageLine[] = [];
        // The same effective ceiling the priced runtime enforces (0 for own-key, unset or above the approved maximum).
        const ceiling = managedMonthlyAllowanceAudMicros(grant, deps.managedCeilings);
        if (ceiling > 0) {
          lines.push({ label: 'Titan-managed AI (A$ cents)', used: centsUp(managed), limit: centsDown(BigInt(ceiling)) || null });
        }
        if (budget?.companyMonthlyAudMicros !== undefined) {
          lines.push({ label: 'Your monthly AI limit (A$ cents)', used: centsUp(aud), limit: centsDown(BigInt(budget.companyMonthlyAudMicros)) || null });
        }
        if (budget?.companyMonthlyTokens !== undefined) {
          lines.push({ label: 'Your monthly AI limit (tokens)', used: count(tokens), limit: budget.companyMonthlyTokens });
        }
        return lines;
      });

      return Object.freeze({
        key_mode: keyMode,
        ...(renewsAt === undefined ? {} : { renews_at: renewsAt }),
        // No add-ons are sold yet (#707), so the honest answer is none.
        addons: [],
        usage,
        usage_period: month.period,
      });
    } catch {
      return null;
    }
  };
}
