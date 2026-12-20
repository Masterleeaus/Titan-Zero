// Donor e74cfa4523de1fc33fa7c7b867cc90accecc2923; packages/titan-platform/src/ported/titan-workforce/starter-agents/starter-agent-registry.ts; blob 90539c233f44b0fa5b7b762de71e0ba2691ed2b8.
// Ported from Titan Zero extension (portable-core): titan-workforce/starter-agents/starter-agent-registry.mjs
import registry from './starter-agent-registry.json' with { type: 'json' };
export const STARTER_AGENT_REGISTRY=Object.freeze(registry);
export function listStarterAgents(){return registry.agents.map(x=>({...x,operational_domains:[...x.operational_domains]}));}
export function getStarterAgent(key: unknown){const k=String(key||'').trim().toLowerCase();return listStarterAgents().find(x=>x.agent_key===k)||null;}
export function assertStarterAgentCompany(input: { readonly company_id?: unknown } = {}){const id=String(input.company_id||'').trim();if(!id)throw new Error('company_id-required');return id;}
