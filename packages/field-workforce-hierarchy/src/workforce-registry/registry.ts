// Donor e74cfa4523de1fc33fa7c7b867cc90accecc2923; packages/titan-platform/src/workforce-registry/registry.ts; blob 82d6a2c74fa95ee664ecc30598276f2adb27456d.
import registry from "./workforce-runtime-registry.json" with { type: "json" };
export type CanonicalSurface="zero"|"go"|"hub";
export type WorkforcePosition="Orchestrator"|"Manager"|"Specialist"|"Worker";
export type RuntimeAgent=(typeof registry.agents)[number];
const byId=new Map(registry.agents.map(a=>[a.agent_id,a] as const));
export function getRuntimeAgent(agent_id:string):RuntimeAgent{
 const a=byId.get(String(agent_id??"").trim()); if(!a)throw new Error("workforce-agent-not-found"); return a;
}
export function listRuntimeAgents():readonly RuntimeAgent[]{return registry.agents;}
export function assertCompanyBoundary(company_id:string){const v=String(company_id??"").trim();if(!v)throw new Error("company_id-required");return v;}
export const WORKFORCE_RUNTIME_REGISTRY=registry;
