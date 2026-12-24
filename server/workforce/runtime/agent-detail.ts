/**
 * One agent's detail for the owner screen (#1344): GET /api/workforce/agents/:agentId.
 *
 * Reads the persistent roster agent, the company's runs and the in-process operator controls, and projects them
 * through buildAgentView (./agent-view.ts). Read only: nothing here writes, starts or stops work.
 *
 * Company scope: the company comes only from the verified session. The agent is looked up in that company, and
 * runs are read for that company only; buildAgentView drops any run from another company.
 *
 * Run attribution matches the review inbox (agentRunsFromRecords): an agent is on a run when it is the team's
 * coordinator or a member, appears in the handoff path, or is the agent waiting on an approval.
 *
 * State matches the roster list: the persisted roster status, made more restrictive by an operator control
 * (paused, disabled or retired) while the roster says active. A control never revives an inactive agent.
 */
import type { RosterAgent } from '../roster.ts';
import { buildAgentView, type AgentRunInput, type AgentView } from './agent-view.ts';
import type { AgentControlEntry, ControlState } from './controls.ts';
import type { RunRecord } from './run.ts';

/** Agent ids are roster ids: short, printable, no path separators. Anything else is refused before any read. */
export const AGENT_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export interface AgentDetailDeps {
  getAgent: (companyId: string, agentId: string) => Promise<RosterAgent | undefined>;
  listRuns: (companyId: string) => Promise<readonly RunRecord[]>;
  /** The role's display name from the active catalogue, or null when the role is not in it. */
  roleName: (roleId: string) => string | null;
  controlState: () => ControlState;
  now?: () => Date;
}

/** True when the agent takes part in the run, by the same rule as the review inbox. */
export function agentOnRun(run: RunRecord, agentId: string): boolean {
  if (run.team?.coordinator === agentId) return true;
  if ((run.team?.members ?? []).includes(agentId)) return true;
  if ((run.path ?? []).includes(agentId)) return true;
  const pending = run.pendingApproval;
  return pending !== null && pending !== undefined && pending.actorKind === 'agent' && pending.actorKey === agentId;
}

/** The status the owner sees, as the roster list shows it. */
export function effectiveAgentState(agent: RosterAgent, control: AgentControlEntry | undefined): string {
  if (agent.status !== 'active') return agent.status;
  const status = control?.status;
  return status === 'paused' || status === 'disabled' || status === 'retired' ? status : agent.status;
}

/** The agent's detail, or null when no agent with that id exists in the company. */
export async function loadAgentDetail(deps: AgentDetailDeps, companyId: string, agentId: string): Promise<AgentView | null> {
  if (!AGENT_ID.test(agentId)) return null;
  const agent = await deps.getAgent(companyId, agentId);
  if (!agent || agent.companyId !== companyId || agent.agentId !== agentId) return null;
  const runs = await deps.listRuns(companyId);
  const own: AgentRunInput[] = runs.filter((run) => run.companyId === companyId && agentOnRun(run, agentId)).map((run) => ({ ...run, agentId }));
  const controls = deps.controlState();
  const name = deps.roleName(agent.roleId);
  const view = buildAgentView({ agent, role: name === null ? null : { name }, controlState: controls, runs: own, now: (deps.now ?? (() => new Date()))() });
  return { ...view, state: effectiveAgentState(agent, controls.agents.get(companyId)?.get(agentId)) };
}
