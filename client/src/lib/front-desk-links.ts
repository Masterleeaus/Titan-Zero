/**
 * Stable links the Front Desk WordPress plugin opens in Titan Zero (#707, plugin #584).
 *
 *   /app/front-desk/upgrade[?plan=assistant|agent_team]  the paid plans for the plugin, on Billing > Plans
 *   /app/front-desk/connect                              Settings > Front Desk, to connect the site
 *   /app/front-desk/trial[?plan=assistant|agent_team]    a paid-plan trial (#1120; trials start on Titan Zero). Until
 *                                                        trial admission exists it opens the plans page saying so.
 *
 * The plugin links to these three paths only, so Titan Zero can move the screens behind them. A visitor who is not
 * signed in comes back to the same link after signing in or creating an account: only these exact paths, with
 * a plan from the list, are remembered, so the return can never send anyone off this site or anywhere else.
 */

export const FRONT_DESK_UPGRADE_PATH = "/app/front-desk/upgrade";
export const FRONT_DESK_CONNECT_PATH = "/app/front-desk/connect";
export const FRONT_DESK_TRIAL_PATH = "/app/front-desk/trial";
export const FRONT_DESK_PLANS_FLAG = "front-desk";

export type FrontDeskTier = "assistant" | "agent_team";
const TIERS: readonly FrontDeskTier[] = ["assistant", "agent_team"];
/** The catalogue version the paid-AI check accepts (server/workforce/runtime/commercial-entitlement.ts). */
const CATALOGUE_VERSION = "2026-12-19";

function tierOf(value: string | null): FrontDeskTier | null {
  return value !== null && (TIERS as readonly string[]).includes(value) ? (value as FrontDeskTier) : null;
}

/** Where /app/front-desk/upgrade goes: Billing > Plans showing the plugin's plans, with the chosen plan if any.
 * The trial link goes to the same page marked as a trial request. */
export function frontDeskUpgradeTarget(search: string, trial = false): string {
  const plan = tierOf(new URLSearchParams(search).get("plan"));
  const target = new URLSearchParams({ tab: "plans", for: FRONT_DESK_PLANS_FLAG });
  if (plan) target.set("plan", plan);
  if (trial) target.set("trial", "1");
  return `/app/billing?${target.toString()}`;
}

/** Where /app/front-desk/connect goes. */
export function frontDeskConnectTarget(): string {
  return "/app/settings?tab=front-desk";
}

/** Whether Billing > Plans was opened for the plugin, and which plan it asked for. */
export function frontDeskPlanChoice(search: string): { forFrontDesk: boolean; plan: FrontDeskTier | null; trial: boolean } {
  const params = new URLSearchParams(search);
  const forFrontDesk = params.get("for") === FRONT_DESK_PLANS_FLAG;
  return { forFrontDesk, plan: forFrontDesk ? tierOf(params.get("plan")) : null, trial: forFrontDesk && params.get("trial") === "1" };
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
 * The plans to show a plugin owner: the same Assistant and Agent Teams plans the app sells, because one paid plan
 * gives AI in both the app and Front Desk (Jason, 23 December 2026). Plans marked as sold only for plugin sites are
 * left out: this checkout refuses them (they have their own billing screen). Assistant first, then Agent Teams,
 * Titan Zero-funded AI before own-key.
 */
export function frontDeskPlans<P extends { features: unknown }>(plans: readonly P[]): P[] {
  return plans
    .map((plan) => ({ plan, meta: commercialPlanOf(plan.features) }))
    .filter((entry): entry is { plan: P; meta: CommercialPlan } => entry.meta !== null && entry.meta.origin === "native")
    .sort((a, b) => TIERS.indexOf(a.meta.tier) - TIERS.indexOf(b.meta.tier) ||
      (a.meta.funding === b.meta.funding ? 0 : a.meta.funding === "managed" ? -1 : 1))
    .map((entry) => entry.plan);
}

/** The owner has not approved a saleable catalogue. Old QueryClient data is not approval.
 * This private discovery surface is deliberately held until a separately reviewed versioned policy replaces it.
 * Existing contract management and generic owner billing are independent of this list.
 */
export function frontDeskLaunchOffers<P>(_cached: readonly P[]): P[] { return []; }

const RETURN_KEY = "tz.frontDeskReturnTo";
const RETURNABLE = /^\/app\/front-desk\/(?:(?:upgrade|trial)(?:\?plan=(?:assistant|agent_team))?|connect)$/;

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
