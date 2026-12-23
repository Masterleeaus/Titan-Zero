/** Non-Stripe legacy flows must not sell or mutate plugin-origin plans. */
import { COMMERCIAL_FEATURE_KEY } from './commercial-catalogue.ts';

export const LEGACY_PLUGIN_BILLING_ERROR = 'Plugin-origin plans require dedicated Stripe billing';

type PlanLike = { features?: unknown };
type PlanReference = { planId?: string | null };
type PlanReader = { getPlan(id: string): Promise<PlanLike | undefined | null> };

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Reject even invalid/obsolete catalogue metadata when it explicitly claims plugin origin.
 * Provider price IDs are deliberately not consulted. */
export function isPluginOriginPlan(plan: PlanLike | null | undefined): boolean {
  return record(record(plan?.features)?.[COMMERCIAL_FEATURE_KEY])?.origin === 'plugin';
}

/** Check the current stored plan for a subscription, receipt, or webhook plan reference. */
export async function isPluginOriginReference(reader: PlanReader, reference: PlanReference | null | undefined): Promise<boolean> {
  return !!reference?.planId && isPluginOriginPlan(await reader.getPlan(reference.planId));
}
