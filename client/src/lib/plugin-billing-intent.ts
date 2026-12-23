/** Carry only bounded public Front Desk destinations through authentication.
 * This is navigation only, not a grant or payment authorization. Never carry
 * arbitrary redirect URLs, site IDs, company IDs, or checkout/provider data.
 */
export const FRONT_DESK_UPGRADE_PATH = '/app/front-desk/upgrade';
export const FRONT_DESK_TRIAL_PATH = '/app/front-desk/trial';
export const FRONT_DESK_CONNECT_PATH = '/app/front-desk/connect';
export const PLUGIN_BILLING = '/app/billing?origin=plugin';
export const PLUGIN_CONNECT = '/app/settings?tab=front-desk';
const BILLING_INTENT = 'plugin_billing';
const CONNECT_INTENT = 'plugin_connect';
const singleValue = (search: string, name: string, expected: string) => {
  const values = new URLSearchParams(search).getAll(name);
  return values.length === 1 && values[0] === expected;
};
import { frontDeskUpgradeTarget } from './front-desk-links.ts';
const safePlan=(search:string): string => singleValue(search,'plan','assistant')?'assistant':singleValue(search,'plan','agent_team')?'agent_team':'';
function planIntent(trial:boolean,search:string):string {
  const tier=safePlan(search);return 'plugin_'+(trial?'trial':'upgrade')+(tier?'_'+tier:'');
}
function intentFromSearch(search: string): string | undefined {
  const values=new URLSearchParams(search).getAll('intent');
  const value=values.length===1?values[0]:'';
  if (value===BILLING_INTENT||value===CONNECT_INTENT||/^plugin_(?:upgrade|trial)(?:_(?:assistant|agent_team))?$/.test(value)) return value;
  return undefined;
}
export function frontDeskIntentDestination(search: string): string | undefined {
  const intent = intentFromSearch(search);
  if(intent===BILLING_INTENT)return PLUGIN_BILLING;
  if(intent===CONNECT_INTENT)return PLUGIN_CONNECT;
  if(!intent)return undefined;
  const match=/^plugin_(upgrade|trial)(?:_(assistant|agent_team))?$/.exec(intent);
  return match?frontDeskUpgradeTarget(match[2]?'?plan='+match[2]:'',match[1]==='trial'):undefined;
}
export function loginForLocation(pathname: string, search: string): string {
  if(pathname===FRONT_DESK_UPGRADE_PATH||pathname===FRONT_DESK_TRIAL_PATH)
    return '/login?intent='+planIntent(pathname===FRONT_DESK_TRIAL_PATH,search);
  if(pathname==='/app/billing'&&singleValue(search,'origin','plugin'))return '/login?intent=plugin_billing';
  if(pathname==='/app/billing'&&singleValue(search,'for','front-desk'))
    return '/login?intent='+planIntent(singleValue(search,'trial','1'),search);
  if (pathname === FRONT_DESK_CONNECT_PATH || (pathname === '/app/settings' && singleValue(search, 'tab', 'front-desk')))
    return '/login?intent=plugin_connect';
  return '/login';
}
/** Only these two known auth routes may carry the fixed intent. */
export function continueFrontDeskIntent(path: '/login' | '/two-step', search: string): string {
  const intent = intentFromSearch(search);
  return intent ? `${path}?intent=${intent}` : path;
}
