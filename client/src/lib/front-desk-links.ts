/**
 * Stable links the Front Desk WordPress plugin opens in Titan Zero (#707, plugin #584).
 *
 *   /app/front-desk/upgrade[?plan=assistant|agent_team]  the paid plans for the plugin, on Billing > Plans
 *   /app/front-desk/connect                              Settings > Front Desk, to connect the site
 *
 * The plugin links to these two paths only, so Titan Zero can move the screens behind them. A visitor who is not
 * signed in comes back to the same link after signing in or creating an account: only these two exact paths, with
 * a plan from the list, are remembered, so the return can never send anyone off this site or anywhere else.
 */

export const FRONT_DESK_UPGRADE_PATH = "/app/front-desk/upgrade";
export const FRONT_DESK_CONNECT_PATH = "/app/front-desk/connect";
export const FRONT_DESK_PLANS_FLAG = "front-desk";

export type FrontDeskTier = "assistant" | "agent_team";
const TIERS: readonly FrontDeskTier[] = ["assistant", "agent_team"];
/** The catalogue version the paid-AI check accepts (server/workforce/runtime/commercial-entitlement.ts). */
const CATALOGUE_VERSION = "2026-12-19";

function tierOf(value: string | null): FrontDeskTier | null {
  return value !== null && (TIERS as readonly string[]).includes(value) ? (value as FrontDeskTier) : null;
}

/** Where /app/front-desk/upgrade goes: Billing > Plans showing the plugin's plans, with the chosen plan if any. */
export function frontDeskUpgradeTarget(search: string): string {
  const plan = tierOf(new URLSearchParams(search).get("plan"));
  const target = new URLSearchParams({ tab: "plans", for: FRONT_DESK_PLANS_FLAG });
  if (plan) target.set("plan", plan);
  return `/app/billing?${target.toString()}`;
}

/** Where /app/front-desk/connect goes. */
export function frontDeskConnectTarget(): string {
  return "/app/settings?tab=front-desk";
}

/** Whether Billing > Plans was opened for the plugin, and which plan it asked for. */
export function frontDeskPlanChoice(search: string): { forFrontDesk: boolean; plan: FrontDeskTier | null } {
  const params = new URLSearchParams(search);
  const forFrontDesk = params.get("for") === FRONT_DESK_PLANS_FLAG;
  return { forFrontDesk, plan: forFrontDesk ? tierOf(params.get("plan")) : null };
}

type CommercialPlan = { tier: FrontDeskTier; origin: "native" | "plugin"; funding: "managed" | "byok" };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The Titan Zero tier a plan carries, read as strictly as the server's paid-AI check reads it; null otherwise. */
export function commercialPlanOf(features: unknown): CommercialPlan | null {
  if (!isRecord(features)) return null;
  const meta = features.titan_zero_commercial;
  if (!isRecord(meta) || meta.catalogue_version !== CATALOGUE_VERSION || meta.currency !== "AUD") return null;
  const tier = tierOf(typeof meta.tier === "string" ? meta.tier : null);
  if (!tier) return null;
  if (meta.origin !== "native" && meta.origin !== "plugin") return null;
  if (meta.funding !== "managed" && meta.funding !== "byok") return null;
  return { tier, origin: meta.origin, funding: meta.funding };
}

/**
 * The plans to show a plugin owner: only Assistant and Agent Teams plans. When plans sold for plugin sites exist,
 * only those, because today a plugin site can use only a plugin plan's AI; otherwise every Titan Zero plan (if one
 * plan is to cover both the app and the plugin, the plans are simply not split). Assistant first, then Agent Teams,
 * Titan Zero-funded AI before own-key.
 */
export function frontDeskPlans<P extends { features: unknown }>(plans: readonly P[]): P[] {
  const tagged = plans
    .map((plan) => ({ plan, meta: commercialPlanOf(plan.features) }))
    .filter((entry): entry is { plan: P; meta: CommercialPlan } => entry.meta !== null);
  const forPlugin = tagged.filter((entry) => entry.meta.origin === "plugin");
  const chosen = forPlugin.length > 0 ? forPlugin : tagged;
  return chosen
    .sort((a, b) => TIERS.indexOf(a.meta.tier) - TIERS.indexOf(b.meta.tier) ||
      (a.meta.funding === b.meta.funding ? 0 : a.meta.funding === "managed" ? -1 : 1))
    .map((entry) => entry.plan);
}

const RETURN_KEY = "tz.frontDeskReturnTo";
const RETURNABLE = /^\/app\/front-desk\/(?:upgrade(?:\?plan=(?:assistant|agent_team))?|connect)$/;

type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The plugin link to come back to after sign-in, or null for anything else. */
export function returnablePath(pathAndSearch: string): string | null {
  return typeof pathAndSearch === "string" && RETURNABLE.test(pathAndSearch) ? pathAndSearch : null;
}

/** Remembers a plugin link before the sign-in page; anything else is not kept. */
export function rememberFrontDeskReturn(pathAndSearch: string, store: KeyValueStore | null | undefined): void {
  const path = returnablePath(pathAndSearch);
  if (!path || !store) return;
  try { store.setItem(RETURN_KEY, path); } catch { /* storage unavailable: the owner lands on the dashboard */ }
}

/** The remembered plugin link, used once; null when there is none or it is not one of the two plugin links. */
export function takeFrontDeskReturn(store: KeyValueStore | null | undefined): string | null {
  if (!store) return null;
  try {
    const saved = store.getItem(RETURN_KEY);
    store.removeItem(RETURN_KEY);
    return saved === null ? null : returnablePath(saved);
  } catch {
    return null;
  }
}
