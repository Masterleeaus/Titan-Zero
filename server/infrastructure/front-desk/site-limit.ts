/** How many WordPress sites a business may connect to Titan Zero (#707; owner decision, Jason, 23 December 2026).
 *
 * Assistant: 3 sites. Agent Teams: 10 sites. The tier comes from the business's live, company-bound Titan Zero plan
 * (commercial-entitlement.ts), whichever way it was bought, because one paid plan covers the app and Front Desk.
 * Without a paid plan a business may connect one site, so it can pair the site it is buying for and choose a plan.
 * Disconnected sites don't count; sites already connected keep working after a downgrade, but no new one can be
 * added until the business is under its limit.
 */
import type { CommercialGrant } from '../../workforce/runtime/commercial-entitlement.ts';

export const SITE_LIMITS = Object.freeze({ free: 1, assistant: 3, agent_team: 10 } as const);

export function siteLimitFor(grant: CommercialGrant | null): number {
  if (grant?.tier === 'agent_team') return SITE_LIMITS.agent_team;
  if (grant?.tier === 'assistant') return SITE_LIMITS.assistant;
  return SITE_LIMITS.free;
}
