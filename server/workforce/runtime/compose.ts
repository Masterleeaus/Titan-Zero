/**
 * Composition root for the workforce runtime. Builds the tool registry, run engine and approval gate from
 * injected dependencies and fails closed: a missing store, catalogue, approval service, read store or
 * redactor throws at startup, so a half-built runtime is never returned.
 *
 * A trusted, tenant-pinned priced model configuration enables a single-turn text draft through startRun.
 * Without it, or when a legacy spend ledger would create competing authority, model execution is disabled.
 * No database or network access occurs at composition; every dependency is supplied by the caller.
 *
 * Optional controls, budgets and company policy are passed through to the run engine and tool registry.
 * An absent dependency means that check does not run, as before. A roster, when given, seeds the controls
 * state for this company once, at compose time.
 *
 * Handoff resolves the target role's agents from the roster store. With no roster store, every handoff is
 * refused (roster_missing). A role with no roster agent is refused too (roster_role_unstaffed). Compose does
 * not guess agent ids. Each company's first engine call in a process sweeps runs left in 'running' by a crash,
 * once per process per company, and that call waits for the sweep. The sweep is keyed on the company the call
 * names, not on the company the runtime was composed for.
 *
 * onRunFinished, when given, is told about each run that completes, fails or is cancelled. It runs after the
 * transition and its errors are not returned to the caller. The nightly pass covers any run whose hook failed.
 */
import { AiRuntimeError, type CompanyId } from '../../services/ai-runtime/types.ts';
import { tryCompanyId } from '../../services/ai-runtime/company.ts';
import { createApprovalGate, type ApprovalServiceLike } from '../../modules/approvals/approval-gate-adapter.ts';
import { evaluatePolicy, type CompanyPolicy } from '../../modules/approvals/policy-evaluator.ts';
import type { RoleCatalogue } from '../catalogue/loader.ts';
import { registerReadTools, type ReadStore, type TenantReadBinding } from '../tools/read-handlers.ts';
import type { CustomerEmailSend } from '../tools/customer-email.ts';
import { createKnowledgeSearchTool, type KnowledgeSearchPort } from './knowledge-retrieval.ts';
import type { TeamAutonomyEvidence } from './team-autonomy-evidence.ts';
import type { TeamGrantConsumer } from '../../modules/approvals/earned-autonomy-team-grants.ts';
import type { AvailabilityBinding } from '../tools/canonical-availability-read.ts';
import { createRunEngine, type RunEngine, type RunRecord, type RunResult } from './run.ts';
import { validOptionalContext } from './question-trim.ts';
import { createTenantModelProvider, type ModelAllowance } from './tenant-model-provider.ts';
import type { ModelDraftConfig } from './model-draft-config.ts';
import { readModelPolicy } from './model-policy-env.ts';
import { FUNCTIONAL_TEAMS } from '../capabilities/teams/index.ts';
import { MVP_TEAM_IDS } from '../capabilities/mvp-teams.ts';
import type { ModelFailure, ModelProvider, ModelResult } from './model-provider.ts';
import { createTelemetry, withRunTelemetry, type Telemetry } from '../../infrastructure/telemetry/index.ts';
import { createToolRegistry, hashToolParams, type ApprovalGate, type Redactor, type ToolRegistry } from './tool-registry.ts';
import type { AuditSink, RunStore } from './store.ts';
import type { BudgetLedger } from './budgets.ts';
import { canStartWork, createControlState, isRunStopped, seedControls, type ControlState, type RosterSeed } from './controls.ts';
import { recoverInterruptedRuns } from './recovery.ts';
import { createMemoryDutyItemClaims, dutyItemId, type DutyItemClaims } from './duty-item-claims.ts';
import { siteModelRunId, siteReviewRunId, SITE_DRAFT_ROLE, type SiteModelIdentity } from './site-model-identity.ts';
import type { AssistantDraftField } from './assistant-fields.ts';
import { SITE_REVIEWS, isSiteReview, reviewSummary, encodeReviewSummary, type SiteReviewId, type SiteReviewAssignment } from '../../infrastructure/front-desk/site-team-review.ts';
import { DUTY_DRAFT_TOOL, REPEAT_DRAFT_DAYS, TEAM_DUTY_RUNS, dutyDraftParams, dutyOfRun, dutyOutcome, dutyReads, dutyTools, encodeDutyReceipt, isTeamDuty,
  type DutyAssignment, type DutyDraft, type DutyFinding, type DutyInput, type DutyReceipt, type TeamDutyId } from '../capabilities/mvp-duty-runs.ts';

export type PolicyEvaluator = typeof evaluatePolicy;

/** Operator control state. state() is read at each tool call. replace() is needed only when a roster seeds it. */
export interface ControlSource {
  state(): ControlState;
  replace?(next: ControlState): void;
}

/**
 * Synchronous read of one company's roster agents, used by handoff. The in-memory roster (roster.ts
 * listAgents) fits directly. An async store (pg-roster) must be read into a snapshot first, because the
 * engine checks the roster inside a synchronous call path.
 */
export interface RosterReader {
  listAgents(companyId: string): readonly { agentId: string; roleId: string }[];
}

export interface WorkforceRuntimeDeps {
  /** Run and audit persistence. Required. */
  store: RunStore;
  /** Validated role catalogue from loadRoleCatalogue. Required. */
  catalogue: RoleCatalogue;
  /** ApprovalService (or a test double with the same three methods). Required. */
  approvalService: ApprovalServiceLike;
  /** Data access for the bound read tools. Required. */
  readStore: ReadStore;
  /** Tenant- and learner-scoped Academy retrieval. When present, registers course_knowledge.search for AI and workflow runs. */
  courseKnowledgeSearch?: KnowledgeSearchPort;
  /** Optional: pins each handler-group read (groups 00 to 04) to its company in its own tenant transaction. Absent: those reads have no executor and refuse. */
  tenantReads?: TenantReadBinding;
  /** Optional: answers availability.read from canonical booking availability, one tenant transaction per call. Absent: the group 00 business_hours read stays. */
  availabilityReads?: AvailabilityBinding;
  /** Secret redactor for tool output and refusal messages. Required by the tool registry. */
  redact: Redactor;
  /**
   * Optional: the repeat rule for team duty drafts (duty-item-claims.ts). Absent: claims are kept in this process
   * only. Production with more than one process should pass createPostgresDutyItemClaims.
   */
  dutyClaims?: DutyItemClaims;
  /**
   * Optional: email delivery for approved customer_messages.send calls (tools/customer-email.ts over the durable
   * outbox in tools/customer-email-outbox.ts). Absent: that tool returns not_implemented and nothing is sent.
   */
  customerEmail?: CustomerEmailSend;
  /**
   * Optional: records each approved, sent team email as earned-autonomy evidence (team-autonomy-evidence.ts,
   * migration 0087). Absent: nothing is recorded and the owner's progress shows no team scopes.
   */
  teamAutonomyEvidence?: TeamAutonomyEvidence;
  /**
   * Optional: the dispatch check for an owner's autonomy grant on Agent Team customer emails (migration 0096).
   * Absent: every team email asks for approval.
   */
  teamGrant?: TeamGrantConsumer;
  /** The company this process serves. Optional at compose time; health reports identity not ready when absent or invalid. */
  companyScope?: unknown;
  /** Defaults to the store's audit log. */
  audit?: AuditSink;
  policyEvaluator?: PolicyEvaluator;
  /** Operator controls (pause, disable, retire, stop). Absent: the engine runs no control checks. */
  controls?: ControlSource;
  /** Per-run tool-call and spend ledger. Absent: budgets are not enforced. */
  budgets?: BudgetLedger;
  /** Company rules for the tool registry (requireApprovalFor, deniedTools). Absent: no company rules. */
  companyPolicy?: CompanyPolicy;
  /** Roster agents of this company. Seeds controls once at compose time. Needs companyScope and, with controls, a replace(). */
  roster?: readonly RosterSeed[];
  /** Roster store for handoff: maps a target role to its roster agent ids. Absent: every handoff is refused. */
  rosterStore?: RosterReader;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  newId?: () => string;
  /** Called after a run completes, fails or is cancelled. Absent: nothing is called. */
  onRunFinished?: (companyId: string, runId: string) => unknown;
  /** Optional. Run start, finish and failure spans (issue #381). Absent: no spans are emitted. */
  telemetry?: Telemetry;
  /** Internal server configuration; authorize must verify the persisted actor/run/consent and current entitlement. */
  modelDraft?: ModelDraftConfig;
}

export interface ModelRefusal {
  ok: false;
  reason: 'model_not_configured';
  run: null;
}

/** Refused by compose before the engine runs: the roster cannot name the target role's agents. */
export interface RosterRefusal {
  ok: false;
  reason: 'roster_missing' | 'roster_role_unstaffed';
  run: null;
}

/** optionalContext: context the draft can do without, most useful first; sent only while it fits the caps (#710). */
export interface ModelDraftInput { system: string; prompt: string; maxOutputTokens: number; optionalContext?: readonly string[] }
export type ModelRunResult = RunResult | { ok: false; reason: ModelFailure | 'model_not_configured' | 'model_input_required' | 'model_run_not_supported' | 'model_authorization_denied'; run: RunRecord | null };

/** startRun accepts an explicitly prepared text-only draft; lower-level model settlement stays internal. */
export interface WorkforceEngine extends Omit<RunEngine, 'startRun' | 'handoff' | 'beginModelTurn' | 'finishPricedDraft'> {
  startRun(companyId: unknown, runId: string, input?: ModelDraftInput): Promise<ModelRunResult>;
  handoff(companyId: unknown, runId: string, input: { actor: unknown; toRole: string }): Promise<RunResult | RosterRefusal>;
}

/**
 * A team duty run. Drafts staged for review are returned here once; nothing was sent. A run that waits for an
 * owner or admin approval returns the draft it waits on; resumeTeamDuty stages it once the approval is granted.
 */
export type TeamDutyResult =
  | { status: 'completed'; run: RunRecord; receipt: DutyReceipt; drafts: DutyDraft[]; pending: null; findings: DutyFinding[] }
  | { status: 'awaiting_approval'; run: RunRecord; receipt: null; drafts: DutyDraft[]; pending: { approvalId: string; draft: DutyDraft }; findings: DutyFinding[] };

export interface WorkforceRuntime {
  companyScope: CompanyId | null;
  store: RunStore;
  catalogue: RoleCatalogue;
  registry: ToolRegistry;
  gate: ApprovalGate;
  policyEvaluator: PolicyEvaluator;
  engine: WorkforceEngine;
  /** The controls source passed to the engine, or null when none was given and no roster seeded one. */
  controls: ControlSource | null;
  /** Configuration metadata only. No transport callable is exposed to consumers. */
  model: Readonly<Pick<ModelProvider, 'version' | 'model'>> | null;
  /** Trusted server caller only: creates its own persisted run, never accepts a client run id or team. */
  draftForActor(companyId: unknown, actorId: string, input: ModelDraftInput, field?: AssistantDraftField): Promise<ModelRunResult>;
  /** Trusted signed site adapter only. Recheck the live site grant before every protected model effect. */
  draftForSite(companyId: unknown, identity: SiteModelIdentity, authorize: () => Promise<boolean>, input: ModelDraftInput): Promise<ModelRunResult>;
  /** A bounded canonical read performed by an assigned Team specialist, with no model or write tools. */
  runSiteReview(companyId:unknown,identity:SiteModelIdentity,review:SiteReviewId,authorize:()=>Promise<boolean>,resolve:()=>Promise<SiteReviewAssignment|null>):Promise<RunRecord|null>;
  /**
   * One fixed MVP team duty, run by its assigned specialist with fixed canonical reads, staged drafts only and no
   * model. authorize must check the current owner/admin and paid plan; resolve the current roster assignment.
   */
  runTeamDuty(companyId:unknown,duty:TeamDutyId,input:DutyInput,authorize:()=>Promise<boolean>,resolve:()=>Promise<DutyAssignment|null>):Promise<TeamDutyResult|null>;
  /** Stages the draft a duty run waits on, once a person approved it, and finishes the run. Same checks as runTeamDuty. */
  resumeTeamDuty(companyId:unknown,runId:string,draft:DutyDraft,authorize:()=>Promise<boolean>,resolve:()=>Promise<DutyAssignment|null>):Promise<TeamDutyResult|null>;
  /** Model receives only server-prepared business context; live owner/admin required. */
  draftForBusiness(companyId: unknown, actorId: string, input: ModelDraftInput): Promise<ModelRunResult>;
  /** Explicit text-only request; current native owner/admin and persisted active coordinator required. */
  draftForTeam(companyId: unknown, actorId: string, teamId: string, input: ModelDraftInput): Promise<ModelRunResult>;
}

const REQUIRED_STORE_METHODS = ['insertRun', 'updateRun', 'getRun', 'listRuns', 'appendAudit', 'listAudit'] as const;

function requireDep(value: unknown, name: string): void {
  if (value === undefined || value === null) throw new AiRuntimeError('config_invalid', `workforce runtime needs ${name}`);
}

/** Companies whose interrupted runs have already been swept (or are being swept) in this process. */
const sweptCompanies = new Set<string>();
/** The sweep each company's engine awaits before its first call. Removed on failure so a later call retries. */
const companySweeps = new Map<string, Promise<unknown>>();

interface SweepDeps {
  store: RunStore;
  audit: AuditSink;
  now: () => Date;
  newId?: () => string;
}

/** Starts the recovery sweep for one company on its first call in this process. Later calls reuse it. */
function sweepCompanyOnce(companyId: CompanyId, deps: SweepDeps): Promise<unknown> {
  const key = companyId as string;
  if (sweptCompanies.has(key)) return companySweeps.get(key) ?? Promise.resolve();
  sweptCompanies.add(key);
  const sweep = recoverInterruptedRuns(deps, companyId).catch((err: unknown) => {
    sweptCompanies.delete(key);
    companySweeps.delete(key);
    throw err;
  });
  sweep.catch(() => undefined);
  companySweeps.set(key, sweep);
  return sweep;
}

/** The company an engine argument names: a bare company id, or the companyId field of a create input. */
function companyNamedBy(value: unknown): unknown {
  if (value !== null && typeof value === 'object' && 'companyId' in value) return (value as { companyId: unknown }).companyId;
  return value;
}

/** Test seam: forget which companies were swept. Not used by the runtime. */
export function resetCompanySweepsForTests(): void {
  sweptCompanies.clear();
  companySweeps.clear();
}

/** #1089: workload attribution; commercial mode shares the owner's monthly ledger across workloads. */
const ASSISTANT_TEAM_IDS: ReadonlySet<string> = new Set(['reactive-assistant', 'front-desk-assistant']);
function modelAllowance(teamId: string): ModelAllowance {
  return ASSISTANT_TEAM_IDS.has(teamId) ? 'assistant' : 'team';
}

export function composeWorkforceRuntime(deps: WorkforceRuntimeDeps): WorkforceRuntime {
  if (!deps || typeof deps !== 'object') throw new AiRuntimeError('config_invalid', 'workforce runtime needs dependencies');
  requireDep(deps.store, 'a run store');
  for (const method of REQUIRED_STORE_METHODS) {
    if (typeof (deps.store as unknown as Record<string, unknown>)[method] !== 'function') {
      throw new AiRuntimeError('config_invalid', `run store is missing ${method}`);
    }
  }
  requireDep(deps.catalogue, 'a role catalogue');
  if (!(deps.catalogue instanceof Map)) throw new AiRuntimeError('config_invalid', 'role catalogue must be a role map');
  requireDep(deps.approvalService, 'an approval service');
  requireDep(deps.readStore, 'a read store');
  requireDep(deps.redact, 'a redactor');

  const scoped = deps.companyScope === undefined ? null : tryCompanyId(deps.companyScope);
  const modelConfig = deps.modelDraft;
  // Model drafts use the priced ledger alone. Never silently bypass or double
  // charge an existing legacy tool/spend budget. Mixed-mode runs stay disabled.
  // Rostered runs with no requesting person are Agent Teams work and spend the Agent Teams allowance.
  const configuredModel = scoped && modelConfig && !deps.budgets ? createTenantModelProvider(modelConfig.env, { ...modelConfig, companyId: scoped, allowance: 'team', origin: 'native' }) : null;
  const actorDraftConfigured = !!modelConfig && !deps.budgets && typeof modelConfig.authorizeActor === 'function' &&
    typeof modelConfig.pool?.connect === 'function' &&
    (modelConfig.commercial !== undefined ? typeof modelConfig.resolveTokenPolicy === 'function' :
      modelConfig.env.WORKFORCE_MODEL_COMMERCIAL_REQUIRED !== 'true' &&
      typeof modelConfig.env.WORKFORCE_OPENAI_API_KEY === 'string' &&
      !!modelConfig.env.WORKFORCE_OPENAI_API_KEY.trim() && readModelPolicy(modelConfig.env).ok);

  let controls: ControlSource | null = deps.controls ?? null;
  if (deps.roster !== undefined) {
    if (scoped === null) throw new AiRuntimeError('config_invalid', 'roster seeding needs a valid company scope');
    if (controls === null) {
      let snapshot = seedControls(createControlState(), scoped, deps.roster, { now: deps.now });
      controls = { state: () => snapshot, replace: (next) => { snapshot = next; } };
    } else if (typeof controls.replace !== 'function') {
      throw new AiRuntimeError('config_invalid', 'roster seeding needs a replaceable controls source');
    } else {
      controls.replace(seedControls(controls.state(), scoped, deps.roster, { now: deps.now }));
    }
  }

  if (deps.rosterStore !== undefined && deps.rosterStore !== null && typeof deps.rosterStore.listAgents !== 'function') {
    throw new AiRuntimeError('config_invalid', 'roster store needs listAgents');
  }
  const rosterStore = deps.rosterStore ?? null;
  // No roster store means no agent ids: the handoff check sees none and the engine refuses before it runs.
  const rosterAgents = (companyId: CompanyId, roleId: string): readonly string[] =>
    rosterStore === null ? [] : rosterStore.listAgents(companyId).filter((agent) => agent.roleId === roleId).map((agent) => agent.agentId);

  const gate = createApprovalGate(deps.approvalService);
  const dutyClaims: DutyItemClaims = deps.dutyClaims ?? createMemoryDutyItemClaims();
  const audit = deps.audit ?? { record: (event) => deps.store.appendAudit(event) };
  const teamEvidence = deps.teamAutonomyEvidence;
  const registry = createToolRegistry({
    gate, redact: deps.redact, audit, now: deps.now, companyPolicy: deps.companyPolicy,
    ...(teamEvidence !== undefined ? { onApprovedTeamSend: (event) => teamEvidence.recordApprovedSend(event) } : {}),
    ...(deps.teamGrant !== undefined ? { teamGrant: deps.teamGrant } : {}),
  });
  registerReadTools(registry, deps.readStore, undefined, deps.tenantReads, deps.availabilityReads, deps.customerEmail);
  if (deps.courseKnowledgeSearch) registry.register(createKnowledgeSearchTool(deps.courseKnowledgeSearch, 'course_knowledge.search'));

  const engineCore = withRunTelemetry(createRunEngine({
    registry,
    store: deps.store,
    audit,
    now: deps.now,
    sleep: deps.sleep,
    newId: deps.newId,
    controls: controls ?? undefined,
    budgets: deps.budgets,
    rosterAgents,
  }), deps.telemetry ?? createTelemetry({ enabled: false }));

  // Sweep interrupted runs once per process for each company, on that company's first call. The call waits for
  // the sweep, so no engine work for a company runs before its sweep has finished.
  const sweepDeps: SweepDeps = { store: deps.store, audit, now: deps.now ?? (() => new Date()), newId: deps.newId };
  const ready = async (companyId: unknown): Promise<void> => {
    const company = tryCompanyId(companyId);
    // An invalid company gets no sweep. The engine refuses it.
    if (company !== null) await sweepCompanyOnce(company, sweepDeps);
  };
  const gated =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      await ready(companyNamedBy(args[0]));
      return fn(...args);
    };

  const notifyFinished = (companyId: unknown, runId: unknown, result: RunResult): void => {
    if (!result.ok || !deps.onRunFinished || typeof companyId !== 'string' || typeof runId !== 'string') return;
    try {
      const pending = deps.onRunFinished(companyId, runId);
      if (pending instanceof Promise) pending.catch(() => undefined);
    } catch {
      // The hook never changes the run's outcome. The nightly pass covers what it missed.
    }
  };
  const finished =
    (fn: (companyId: unknown, runId: string, reason?: string) => Promise<RunResult>) =>
    async (companyId: unknown, runId: string, reason?: string): Promise<RunResult> => {
      await ready(companyId);
      const result = await fn(companyId, runId, reason);
      notifyFinished(companyId, runId, result);
      return result;
    };

  async function startDraft(companyId: unknown, runId: string, input?: ModelDraftInput, actorId?: string, agentId?: string, businessContext = false, site?: {identity:SiteModelIdentity;authorize:()=>Promise<boolean>}): Promise<ModelRunResult> {
    if (!modelConfig || (actorId === undefined && !site ? !configuredModel || scoped === null : !actorDraftConfigured)) return { ok: false, reason: 'model_not_configured', run: null };
    const company = tryCompanyId(companyId);
    if (company === null || (scoped !== null && company !== scoped) || typeof runId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(runId)) {
      return { ok: false, reason: 'model_authorization_denied', run: null };
    }
    if (!input || typeof input !== 'object' || ![Object.prototype,null].includes(Object.getPrototypeOf(input)) ||
        Reflect.ownKeys(input).length !== (Object.hasOwn(input,'optionalContext') ? 4 : 3)) return { ok: false, reason: 'model_input_required', run: null };
    const system = Object.getOwnPropertyDescriptor(input,'system');
    const prompt = Object.getOwnPropertyDescriptor(input,'prompt');
    const limit = Object.getOwnPropertyDescriptor(input,'maxOutputTokens');
    const extra = Object.getOwnPropertyDescriptor(input,'optionalContext');
    if (extra && (!('value' in extra) || !validOptionalContext(extra.value))) return { ok: false, reason: 'invalid_input', run: null };
    if (!system || !('value' in system) || typeof system.value !== 'string' ||
        !prompt || !('value' in prompt) || typeof prompt.value !== 'string' || !prompt.value.trim() ||
        !limit || !('value' in limit) || !Number.isSafeInteger(limit.value) || limit.value < 1 || limit.value > 2048) {
      return { ok: false, reason: 'invalid_input', run: null };
    }
    const request = { companyId:company, runId, callId:runId, system:system.value as string, prompt:prompt.value as string, maxOutputTokens:limit.value as number,
      ...(extra ? { optionalContext:Object.freeze([...(extra.value as readonly string[])]) } : {}) };
    // The persisted run UUID is the one logical call id. No client turn id,
    // random replay id or additional call record can grant another dispatch.
    const allowed = async (run: RunRecord): Promise<boolean> => {
      try {
        if (site) {
          const creation = (await deps.store.listAudit(company,runId)).filter(event=>event.kind==='run.created');
          if (creation.length!==1 || creation[0].companyId!==company || creation[0].runId!==runId ||
              creation[0].data.modelSiteConnectionId!==site.identity.connectionId ||
              creation[0].data.modelSiteRequestId!==site.identity.requestId ||
              creation[0].data.modelSitePairingRevision!==site.identity.pairingRevision ||
              creation[0].data.modelRequestedBy!==undefined || run.team.coordinator!==SITE_DRAFT_ROLE ||
              siteModelRunId(company,site.identity)!==runId || (await site.authorize())!==true) return false;
        } else if (run.team.coordinator===SITE_DRAFT_ROLE) return false;
        if (actorId !== undefined) {
          // The actor is bound to the immutable creation audit of this run, not to prompt/body metadata.
          const creation = (await deps.store.listAudit(company, runId)).filter(event => event.kind === 'run.created');
          if (creation.length !== 1 || creation[0].companyId !== company || creation[0].runId !== runId ||
              creation[0].data.modelRequestedBy !== actorId ||
              !(await modelConfig.authorizeActor?.(company, actorId))) return false;
          if ((creation[0].data.modelBusinessContext === true) !== businessContext ||
              (businessContext && (await modelConfig.authorizeBusinessActor?.(company,actorId)) !== true)) return false;
          if (agentId !== undefined) {
            if (!controls || creation[0].data.modelRequestedAgent !== agentId ||
                (await modelConfig.resolveTeamAgent?.(company, actorId, run.team.id, run.team.coordinator)) !== agentId ||
                !canStartWork(controls.state(),company,agentId).allowed) return false;
          } else if (creation[0].data.modelRequestedAgent !== undefined) return false;
        }
        if (controls) {
          const state = controls.state();
          if (isRunStopped(state,runId,company)) return false;
          if (actorId === undefined && !site) {
            const agents = rosterAgents(company,run.team.coordinator);
            if (agents.length !== 1 || !canStartWork(state,company,agents[0]).allowed) return false;
          }
        }
        return (await modelConfig.authorize(company,runId,runId)) === true;
      } catch { return false; }
    };
    try {
      await ready(company);
      const queued = await engineCore.getRun(company,runId);
      if (!queued || queued.companyId !== company || !(await allowed(queued))) return { ok: false, reason: 'model_authorization_denied', run: null };
      if (queued.status !== 'queued') return { ok: false, reason: 'run_not_queued', run: queued };
      if (queued.budget.maxToolCalls !== 0 || queued.budget.toolCalls !== 0 || queued.budget.tokensUsed !== 0 ||
          !Number.isSafeInteger(queued.budget.maxTokens) || queued.budget.maxTokens < 1 ||
          queued.path.length !== 1 || queued.path[0] !== queued.team.coordinator ||
          queued.delegations.length !== 0 || queued.pendingApproval !== null) {
        return { ok: false, reason: 'model_run_not_supported', run: null };
      }
      let activeVersion: number | null = null;
      const liveAuthorized = async (co: string, id: string, call: string): Promise<boolean> => {
        if (co !== company || id !== runId || call !== runId || activeVersion === null) return false;
        const current = await engineCore.getRun(company,runId);
        return !!current && current.companyId === company && current.status === 'running' &&
          current.version === activeVersion && await allowed(current);
      };
      const provider = createTenantModelProvider(modelConfig.env,{
        ...modelConfig, companyId:company, authorize:liveAuthorized, allowance:modelAllowance(queued.team.id), origin:site?'plugin':'native',
        policy:{...modelConfig.policy,maxRunTokens:Math.min(modelConfig.policy.maxRunTokens,queued.budget.maxTokens)},
      });
      if (!provider) return { ok: false, reason: 'model_not_configured', run: null };
      const started = await engineCore.startRun(company,runId);
      if (!started.ok) return started;
      activeVersion = started.run.version;
      const headroom = await engineCore.beginModelTurn(company,runId);
      if (!headroom.ok) return headroom;
      if (headroom.run.version !== activeVersion) return { ok: false, reason: 'outcome_uncertain', run: null };
      let result: ModelResult;
      try {
        result = await provider.complete(request);
        if (result.ok && !(await liveAuthorized(company,runId,runId))) result = { ok:false,reason:'unavailable' };
      } catch { result = { ok:false,reason:'unavailable' }; }
      const ended = await engineCore.finishPricedDraft(company,runId,activeVersion,
        result.ok === true ? {ok:true,tokens:result.usage.totalTokens} : {ok:false,reason:result.reason});
      notifyFinished(company,runId,ended);
      if (!ended.ok) return ended;
      if (result.ok === false) return { ok:false,reason:result.reason,run:ended.run };
      // A membership or entitlement change during final settlement must not deliver the draft.
      if ((actorId !== undefined || site) && !(await allowed(ended.run))) return { ok:false,reason:'model_authorization_denied',run:ended.run };
      return { ok:true,run:ended.run,detail:{draft:result.text,usage:result.usage} };
    } catch {
      // A lost commit response or a competing run change cannot authorize replay
      // or delivery of uncommitted model text. The durable ledger retains usage.
      return {ok:false,reason:'outcome_uncertain',run:null};
    }
  }

  async function draftForActor(companyId: unknown, actorId: string, input: ModelDraftInput, teamId?: string, businessContext = false, field?: AssistantDraftField): Promise<ModelRunResult> {
    if (!actorDraftConfigured || !modelConfig) return { ok:false, reason:'model_not_configured', run:null };
    const company = tryCompanyId(companyId);
    if (!company || (scoped !== null && company !== scoped) || typeof actorId !== 'string' || !actorId.trim() || actorId.length > 128)
      return { ok:false, reason:'model_authorization_denied', run:null };
    try {
      if (!(await modelConfig.authorizeActor?.(company, actorId)) ||
          (businessContext && (await modelConfig.authorizeBusinessActor?.(company,actorId)) !== true)) return { ok:false, reason:'model_authorization_denied', run:null };
      // Deny known unpaid requests before allocating a durable run. All live run checks remain.
      if (modelConfig.authorizeBeforeRun && (await modelConfig.authorizeBeforeRun(company)) !== true)
        return {ok:false,reason:'model_authorization_denied',run:null};
      const team = teamId === undefined ? undefined : FUNCTIONAL_TEAMS.find(t => t.id === teamId && MVP_TEAM_IDS.some(id => id === t.id));
      if (teamId !== undefined && (!team || !controls || !deps.catalogue.has(team.coordinator))) return {ok:false,reason:'model_authorization_denied',run:null};
      const agentId = team ? await modelConfig.resolveTeamAgent?.(company,actorId,team.id,team.coordinator) : undefined;
      if (team && (!agentId || !controls || !canStartWork(controls.state(),company,agentId).allowed)) return {ok:false,reason:'model_authorization_denied',run:null};
      const coordinator = team?.coordinator ?? 'assistant-draft';
      await ready(company);
      const created = await engineCore.createRun({
        companyId:company,
        team:{ id:team?.id ?? 'reactive-assistant', name:team?.name ?? 'Reactive Assistant', coordinator, members:[coordinator],
          roles:{[coordinator]:{id:coordinator,handoffTo:[],tools:[]}} },
        budget:{maxTokens:modelConfig.policy.maxRunTokens,maxToolCalls:0},
        modelRequestedBy:actorId,
        ...(agentId ? {modelRequestedAgent:agentId} : {}),
        ...(businessContext ? {modelBusinessContext:true} : {}),
        ...(field !== undefined ? {modelAssistantField:field} : {}),
      });
      if (!created.ok) return created;
      const result = await startDraft(company,created.run.id,input,actorId,agentId ?? undefined,businessContext);
      // An authorization/config/input refusal before start must not leave an orphan queued run.
      if (!result.ok) {
        const saved = await engineCore.getRun(company,created.run.id);
        if (saved?.status === 'queued') await engineCore.cancel(company,created.run.id,'draft_refused');
      }
      return result;
    } catch {
      return { ok:false, reason:'outcome_uncertain', run:null };
    }
  }

  async function draftForSite(companyId:unknown,identity:SiteModelIdentity,authorize:()=>Promise<boolean>,input:ModelDraftInput):Promise<ModelRunResult> {
    if (!actorDraftConfigured || !modelConfig) return {ok:false,reason:'model_not_configured',run:null};
    const company=tryCompanyId(companyId);
    if(!company || (scoped!==null && scoped!==company) || typeof authorize!=='function' || !siteModelRunId(company,identity))
      return {ok:false,reason:'model_authorization_denied',run:null};
    try {
      if((await authorize())!==true || (modelConfig.authorizeBeforeRun && (await modelConfig.authorizeBeforeRun(company))!==true))
        return {ok:false,reason:'model_authorization_denied',run:null};
      const bound=Object.freeze({connectionId:identity.connectionId,requestId:identity.requestId,pairingRevision:identity.pairingRevision});
      await ready(company);
      const runId=siteModelRunId(company,bound)!;
      // The existing run store's unique insert is the durable idempotency claim. Never redispatch
      // a repeated/uncertain request, even if its previous result could not be returned.
      if(await engineCore.getRun(company,runId)) return {ok:false,reason:'run_not_queued',run:null};
      const created=await engineCore.createRun({
        companyId:company,
        team:{id:'front-desk-assistant',name:'Front Desk Assistant',coordinator:SITE_DRAFT_ROLE,members:[SITE_DRAFT_ROLE],
          roles:{[SITE_DRAFT_ROLE]:{id:SITE_DRAFT_ROLE,handoffTo:[],tools:[]}}},
        budget:{maxTokens:modelConfig.policy.maxRunTokens,maxToolCalls:0},
        modelSiteRequest:bound,
      });
      if(!created.ok) return created;
      const result=await startDraft(company,created.run.id,input,undefined,undefined,false,{identity:bound,authorize});
      if(!result.ok) {
        const saved=await engineCore.getRun(company,created.run.id);
        if(saved?.status==='queued') await engineCore.cancel(company,created.run.id,'site_draft_refused');
      }
      return result;
    } catch { return {ok:false,reason:'outcome_uncertain',run:null}; }
  }

  async function runSiteReview(companyId:unknown,identity:SiteModelIdentity,reviewId:SiteReviewId,authorize:()=>Promise<boolean>,resolve:()=>Promise<SiteReviewAssignment|null>):Promise<RunRecord|null> {
    const company=tryCompanyId(companyId);
    const reviewControls=controls;
    if(!company || (scoped!==null && scoped!==company) || !isSiteReview(reviewId) || !reviewControls) return null;
    const runId=siteReviewRunId(company,identity);
    if(!runId) return null;
    const review=SITE_REVIEWS[reviewId];
    const role=deps.catalogue.get(review.role);
    if(!role || !role.tools.includes(review.tool) || role.toolAccess?.[review.tool]!=='read' ||
       role.toolRisk?.[review.tool]!=='low' || !registry.has(review.tool)) return null;
    try {
      const assignment=await resolve();
      if(!assignment) return null;
      const allowed=async()=>{
        if((await authorize())!==true) return false;
        const current=await resolve();
        return !!current && current.agentId===assignment.agentId && current.leadId===assignment.leadId &&
          canStartWork(reviewControls.state(),company,assignment.agentId).allowed &&
          canStartWork(reviewControls.state(),company,assignment.leadId).allowed &&
          !isRunStopped(reviewControls.state(),runId,company);
      };
      if(!(await allowed())) return null;
      await ready(company);
      if(await engineCore.getRun(company,runId)) return null; // adapter reconciles existing runs, never starts again
      const created=await engineCore.createRun({
        companyId:company,
        team:{id:review.team,name:review.team,coordinator:review.role,members:[review.role],
          roles:{[review.role]:{id:review.role,autonomy:'suggest',handoffTo:[],tools:[review.tool],
            toolAccess:{[review.tool]:'read'},toolRisk:{[review.tool]:'low'}}}},
        budget:{maxTokens:0,maxToolCalls:1},retry:{maxAttempts:1},
        siteReviewRequest:{connectionId:identity.connectionId,requestId:identity.requestId,pairingRevision:identity.pairingRevision,review:reviewId,agentId:assignment.agentId,leadId:assignment.leadId},
      });
      if(!created.ok) return null;
      if(!(await allowed())) {
        await engineCore.cancel(company,runId,'site_review_permission_withdrawn');return null;
      }
      const started=await engineCore.startRun(company,runId);
      if(!started.ok) return null;
      if(!(await allowed())) {
        await engineCore.cancel(company,runId,'site_review_permission_withdrawn');return null;
      }
      const result=await engineCore.callTool(company,runId,{toolId:review.tool,params:{...review.params},
        actor:{kind:'agent',agentId:assignment.agentId,roleId:review.role}});
      // No rows or draft text are persisted or returned. A revoked grant suppresses even the count.
      if(!(await allowed())) {
        if(result.run?.status==='running') await engineCore.cancel(company,runId,'site_review_permission_withdrawn');
        return null;
      }
      if(!result.ok || result.tool?.outcome!=='executed' || result.run.status!=='running') {
        if(result.run?.status==='running') await engineCore.fail(company,runId,'site_review_read_failed');
        return null;
      }
      const summary=reviewSummary(reviewId,result.tool.output);
      if(!summary) {await engineCore.fail(company,runId,'site_review_read_invalid');return null;}
      const completed=await engineCore.complete(company,runId,encodeReviewSummary(summary));
      notifyFinished(company,runId,completed);
      if(!completed.ok || !(await allowed()))return null;
      return completed.run;
    } catch { return null; }
  }

  /** The duty's fixed team snapshot: one role, the duty tools only, with catalogue risk and access. Null on any drift. */
  function dutyTeam(dutyId:TeamDutyId,autonomy:DutyAssignment['autonomy']) {
    const def=TEAM_DUTY_RUNS[dutyId];
    const tools=dutyTools(dutyId);
    const role=deps.catalogue.get(def.role);
    if(!tools || !role) return null;
    // Every duty tool must be one the catalogue role has, as low risk, with the access the duty uses it for.
    for(const tool of tools) {
      const access=tool===DUTY_DRAFT_TOOL ? 'write' : 'read';
      if(!role.tools.includes(tool) || role.toolRisk?.[tool]!=='low' || role.toolAccess?.[tool]!==access || !registry.has(tool)) return null;
    }
    return {id:def.team,name:def.name,coordinator:def.role,members:[def.role],
      roles:{[def.role]:{id:def.role,autonomy,handoffTo:[],tools:[...tools],
        toolAccess:Object.fromEntries(tools.map(t=>[t,t===DUTY_DRAFT_TOOL?'write':'read'])),
        toolRisk:Object.fromEntries(tools.map(t=>[t,'low']))}}};
  }

  /** Live recheck before every effect: the caller's plan and owner check, the same roster assignment, no pause or stop. */
  function dutyAllowed(company:CompanyId,dutyControls:ControlSource,assignment:DutyAssignment,authorize:()=>Promise<boolean>,
    resolve:()=>Promise<DutyAssignment|null>,runId:()=>string|null) {
    return async():Promise<boolean>=>{
      if((await authorize())!==true) return false;
      const current=await resolve();
      // Roster resolution can await storage; a live owner/plan/window check must
      // still pass after that wait, before using the assignment for another effect.
      if((await authorize())!==true) return false;
      const state=dutyControls.state();
      const id=runId();
      return !!current && current.agentId===assignment.agentId && current.leadId===assignment.leadId &&
        current.autonomy===assignment.autonomy &&
        canStartWork(state,company,assignment.agentId).allowed && canStartWork(state,company,assignment.leadId).allowed &&
        (id===null || !isRunStopped(state,id,company));
    };
  }

  /** Stages drafts in order until one waits for approval. Returns the drafts staged, the one waiting, or null on failure. */
  /**
   * Stages drafts one at a time. Each draft's repeat claim is taken just before its own call, so a run that stops
   * part way holds no claim for drafts it never reached. A claim is given back only when the call was refused before
   * anything was staged or sent for approval; a staged draft, a pending approval or any other outcome keeps it.
   */
  async function stageDutyDrafts(company:CompanyId,runId:string,dutyId:TeamDutyId,drafts:readonly DutyDraft[],now:Date,
    actor:{kind:'agent';agentId:string;roleId:string},
    allowed:()=>Promise<boolean>,withdrawn:(run:RunRecord|null)=>Promise<null>):Promise<{staged:DutyDraft[];pending:{approvalId:string;draft:DutyDraft}|null}|null> {
    const staged:DutyDraft[]=[];
    for(const draft of drafts) {
      if(!(await allowed())) return withdrawn(await engineCore.getRun(company,runId));
      const params=dutyDraftParams(draft);
      const key={duty:dutyId,sourceId:draft.sourceId,paramsSha256:hashToolParams(params)};
      // Another run asked about this item in the window, or is asking now: leave it out.
      if(!(await dutyClaims.claim(company,key,runId,REPEAT_DRAFT_DAYS,now))) continue;
      // Claim acquisition can wait on the database. Recheck live authorization before
      // staging, and release only our claim when no stage call has been attempted.
      if(!(await allowed())) {
        await dutyClaims.release(company,key,runId);
        return withdrawn(await engineCore.getRun(company,runId));
      }
      const result=await engineCore.callTool(company,runId,{toolId:DUTY_DRAFT_TOOL,params,actor});
      const effect=result.ok && (result.tool?.outcome==='staged' || result.tool?.outcome==='awaiting_approval');
      const nothingHappened=!effect && (result.tool===null || result.tool===undefined || result.tool.outcome==='refused');
      if(nothingHappened) await dutyClaims.release(company,key,runId);
      if(!(await allowed())) return withdrawn(result.run);
      // The team rule asks before a Finance Administration change: the run waits, nothing is staged yet.
      if(result.ok && result.tool?.outcome==='awaiting_approval' && result.run.status==='awaiting_approval')
        return {staged,pending:{approvalId:result.tool.approvalId,draft}};
      // Otherwise a draft is only ever staged. A refusal or an execution stops the duty.
      if(!result.ok || result.tool?.outcome!=='staged' || result.run.status!=='running') {
        if(result.run?.status==='running') await engineCore.fail(company,runId,'team_duty_draft_refused');
        return null;
      }
      staged.push(draft);
    }
    return {staged,pending:null};
  }

  async function finishDuty(company:CompanyId,runId:string,receipt:DutyReceipt,allowed:()=>Promise<boolean>):Promise<RunRecord|null> {
    const completed=await engineCore.complete(company,runId,encodeDutyReceipt(receipt));
    notifyFinished(company,runId,completed);
    if(!completed.ok || !(await allowed())) return null;
    return completed.run;
  }

  async function runTeamDuty(companyId:unknown,dutyId:TeamDutyId,input:DutyInput,authorize:()=>Promise<boolean>,resolve:()=>Promise<DutyAssignment|null>):Promise<TeamDutyResult|null> {
    const company=tryCompanyId(companyId);
    const dutyControls=controls;
    if(!company || (scoped!==null && scoped!==company) || !isTeamDuty(dutyId) || !dutyControls ||
       typeof authorize!=='function' || typeof resolve!=='function') return null;
    const def=TEAM_DUTY_RUNS[dutyId];
    const reads=dutyReads(dutyId,input);
    const tools=dutyTools(dutyId);
    if(!reads || !tools || !reads.every(read=>tools.includes(read.tool))) return null;
    let runId:string|null=null;
    try {
      const assignment=await resolve();
      if(!assignment || (def.drafts && assignment.autonomy!=='auto')) return null;
      const team=dutyTeam(dutyId,assignment.autonomy);
      if(!team) return null;
      const allowed=dutyAllowed(company,dutyControls,assignment,authorize,resolve,()=>runId);
      if(!(await allowed())) return null;
      await ready(company);
      const created=await engineCore.createRun({companyId:company,team,
        // A draft that waits for approval is counted twice: once when it asks and once when it is resumed.
        budget:{maxTokens:0,maxToolCalls:reads.length+def.maxDrafts*2},retry:{maxAttempts:1}});
      if(!created.ok) return null;
      runId=created.run.id;
      const id=runId;
      const withdrawn=async(current:RunRecord|null)=>{
        if(current && ['queued','running','awaiting_approval'].includes(current.status)) await engineCore.cancel(company,id,'team_duty_permission_withdrawn');
        return null;
      };
      if(!(await allowed())) return withdrawn(created.run);
      const started=await engineCore.startRun(company,id);
      if(!started.ok) return null;
      if(!(await allowed())) return withdrawn(started.run);
      const actor={kind:'agent' as const,agentId:assignment.agentId,roleId:def.role};
      const outputs:unknown[]=[];
      for(const read of reads) {
        const result=await engineCore.callTool(company,id,{toolId:read.tool,params:{...read.params},actor});
        if(!(await allowed())) return withdrawn(result.run);
        if(!result.ok || result.tool?.outcome!=='executed' || result.run.status!=='running') {
          if(result.run?.status==='running') await engineCore.fail(company,id,'team_duty_read_failed');
          return null;
        }
        outputs.push(result.tool.output);
      }
      const now=(deps.now??(()=>new Date()))();
      const recent=def.drafts?await dutyClaims.recent(company,dutyId,REPEAT_DRAFT_DAYS,now):new Set<string>();
      if(!(await allowed())) return withdrawn(await engineCore.getRun(company,id));
      const itemId=(draft:DutyDraft)=>dutyItemId(draft.sourceId,hashToolParams(dutyDraftParams(draft)));
      const found=dutyOutcome(dutyId,outputs,now,draft=>recent.has(itemId(draft)));
      if(!found || found.drafts.length>def.maxDrafts) {
        await engineCore.fail(company,id,'team_duty_read_invalid');return null;
      }
      const outcome=found;
      const staging=await stageDutyDrafts(company,id,dutyId,outcome.drafts,now,actor,allowed,withdrawn);
      if(!staging) return null;
      if(staging.pending) {
        const waiting=await engineCore.getRun(company,id);
        if(!waiting || waiting.status!=='awaiting_approval') return null;
        return {status:'awaiting_approval',run:waiting,receipt:null,drafts:staging.staged,pending:staging.pending,findings:[]};
      }
      const receipt:DutyReceipt={duty:dutyId,items:def.drafts?staging.staged.length:outcome.findings.length,
        drafts:staging.staged.length,truncated:outcome.truncated};
      const run=await finishDuty(company,id,receipt,allowed);
      return run ? {status:'completed',run,receipt,drafts:staging.staged,pending:null,findings:outcome.findings} : null;
    } catch { return null; }
  }

  async function resumeTeamDuty(companyId:unknown,runId:string,draft:DutyDraft,authorize:()=>Promise<boolean>,resolve:()=>Promise<DutyAssignment|null>):Promise<TeamDutyResult|null> {
    const company=tryCompanyId(companyId);
    const dutyControls=controls;
    if(!company || (scoped!==null && scoped!==company) || !dutyControls || typeof runId!=='string' ||
       typeof authorize!=='function' || typeof resolve!=='function' || !draft || typeof draft!=='object') return null;
    try {
      await ready(company);
      const run=await engineCore.getRun(company,runId);
      const dutyId=run ? dutyOfRun(run.team) : null;
      if(!run || !dutyId || run.companyId!==company || run.status!=='awaiting_approval' || run.pendingApproval?.toolId!==DUTY_DRAFT_TOOL) return null;
      const def=TEAM_DUTY_RUNS[dutyId];
      const assignment=await resolve();
      if(!assignment || assignment.autonomy!=='auto' || run.team.roles[def.role]?.autonomy!==assignment.autonomy) return null;
      const allowed=dutyAllowed(company,dutyControls,assignment,authorize,resolve,()=>runId);
      const withdrawn=async(current:RunRecord|null)=>{
        if(current && ['running','awaiting_approval'].includes(current.status)) await engineCore.cancel(company,runId,'team_duty_permission_withdrawn');
        return null;
      };
      if(!(await allowed())) return withdrawn(run);
      // Still waiting for a person: leave the run as it is. Asking the engine would spend a tool call for nothing.
      const decision=await gate.readApproval(company,run.pendingApproval.approvalId);
      if(!decision || decision.status==='pending') return null;
      if(!(await allowed())) return withdrawn(await engineCore.getRun(company,runId));
      const actor={kind:'agent' as const,agentId:assignment.agentId,roleId:def.role};
      // The engine binds the resume to the waiting call: same agent, same tool, same draft text, approved by a person.
      const result=await engineCore.resumeAfterApproval(company,runId,{toolId:DUTY_DRAFT_TOOL,
        params:dutyDraftParams(draft),actor});
      if(!(await allowed())) return withdrawn(result.run);
      if(!result.ok || result.tool?.outcome!=='staged' || result.run.status!=='running') {
        if(result.run?.status==='running') await engineCore.fail(company,runId,'team_duty_draft_refused');
        return null;
      }
      const staged=(await deps.store.listAudit(company,runId))
        .filter(event=>event.kind==='tool.decision' && event.data.toolId===DUTY_DRAFT_TOOL && event.data.outcome==='staged').length;
      if(staged<1 || staged>def.maxDrafts) {await engineCore.fail(company,runId,'team_duty_draft_refused');return null;}
      const receipt:DutyReceipt={duty:dutyId,items:staged,drafts:staged,truncated:false};
      const done=await finishDuty(company,runId,receipt,allowed);
      return done ? {status:'completed',run:done,receipt,drafts:[draft],pending:null,findings:[]} : null;
    } catch { return null; }
  }

  const engine: WorkforceEngine = {
    createRun: gated(engineCore.createRun),
    getRun: gated(engineCore.getRun),
    recordTokens: gated(engineCore.recordTokens),
    callTool: gated(engineCore.callTool),
    resumeAfterApproval: gated(engineCore.resumeAfterApproval),
    delegate: gated(engineCore.delegate),
    closeDelegation: gated(engineCore.closeDelegation),
    complete: finished(engineCore.complete),
    fail: finished((companyId, runId, reason) => engineCore.fail(companyId, runId, reason as string)),
    cancel: finished(engineCore.cancel),
    async handoff(companyId, runId, input) {
      await ready(companyId);
      if (rosterStore === null) return { ok: false, reason: 'roster_missing', run: null };
      const company = tryCompanyId(companyId);
      if (company !== null && rosterAgents(company, input.toRole).length === 0) {
        return { ok: false, reason: 'roster_role_unstaffed', run: null };
      }
      return engineCore.handoff(companyId, runId, input);
    },
    startRun: (companyId, runId, input) => startDraft(companyId,runId,input),
  };

  return {
    companyScope: scoped,
    store: deps.store,
    catalogue: deps.catalogue,
    registry,
    gate,
    policyEvaluator: deps.policyEvaluator ?? evaluatePolicy,
    engine,
    controls,
    model: configuredModel ? Object.freeze({model:configuredModel.model,version:configuredModel.version}) : actorDraftConfigured && modelConfig ? Object.freeze({model:modelConfig.policy.model,version:'workforce-model-v1' as const}) : null,
    draftForActor: (companyId,actorId,input,field) => draftForActor(companyId,actorId,input,undefined,false,field),
    draftForSite,
    runSiteReview,
    runTeamDuty,
    resumeTeamDuty,
    draftForBusiness: (companyId,actorId,input) => draftForActor(companyId,actorId,input,undefined,true),
    draftForTeam: (companyId,actorId,teamId,input) => typeof teamId === 'string' && teamId.length > 0 ? draftForActor(companyId,actorId,input,teamId) : Promise.resolve({ok:false,reason:'model_authorization_denied',run:null}),
  };
}

// Process-wide handle for the health route. Nothing is registered until a composition root calls
// setActiveWorkforceRuntime, so the route reports not ready until then.
let activeRuntime: WorkforceRuntime | null = null;

export function setActiveWorkforceRuntime(runtime: WorkforceRuntime | null): void {
  activeRuntime = runtime;
}

export function getActiveWorkforceRuntime(): WorkforceRuntime | null {
  return activeRuntime;
}
