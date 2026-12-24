/**
 * Startup for the workforce runtime. Composes the runtime from the real stores, the loaded role catalogue and the
 * operator controls, registers it for the health route, and starts the scheduler that runs the nightly jobs.
 *
 * Fail closed:
 * - A missing catalogue, store or composition error leaves no active runtime. Health then reports not ready.
 * - AI model: on the production path the model draft settings are built from the server environment
 *   (model-draft-config.ts) with the AI feature access check as the authorize step (owner decisions 16 December 2026: the
 *   Assistant and Agent Teams are for paid-plan businesses only; free plans keep the low-token features). Missing or malformed settings, or no provider key, leave the model off. The
 *   process-wide runtime has no business scope, so it still refuses model runs; only a business-scoped runtime can
 *   start one, and every call asks the paid-plan check again.
 * - No company scope is set at startup. The process serves many companies, so identity is not ready and health
 *   stays not ready. Each company is swept for interrupted runs on its first call (compose.ts).
 * - No handoff roster store is set, so every handoff is refused. No budget ledger or company policy is set, so
 *   the matching checks do not run. No run can start without a model, so nothing here spends or acts.
 * - Reconciliation runs only when a reconcile function is passed in. The repo has no reconciliation engine yet.
 * - Retention runs as a dry run unless its dryRun option is exactly false.
 *
 * Logs carry status only: a readiness line, the scheduled job ids and one reason code. Errors are logged by code,
 * never by message, so no key or connection string reaches the log. No secret is read here.
 *
 * Dependencies are resolved lazily. The database and approval modules load only when a default is needed, so a
 * caller that passes every dependency loads neither.
 */
import { AiRuntimeError } from '../../services/ai-runtime/types.ts';
import type { ApprovalServiceLike } from '../../modules/approvals/approval-gate-adapter.ts';
import type { RoleCatalogue } from '../catalogue/loader.ts';
import { getActiveCatalogue } from '../catalogue/startup.ts';
import type { CustomerEmailSend } from '../tools/customer-email.ts';
import type { TeamAutonomyEvidence } from './team-autonomy-evidence.ts';
import type { TeamGrantConsumer } from '../../modules/approvals/earned-autonomy-team-grants.ts';
import type { ReadStore, TenantReadBinding } from '../tools/read-handlers.ts';
import type { AvailabilityBinding } from '../tools/canonical-availability-read.ts';
import type { KnowledgeSearchPort } from './knowledge-retrieval.ts';
import { mountPublishedAcademy, type PublishedAcademyMountOptions } from '../courses/store/mount-published-package.ts';
import type { TenantPool } from '../../infrastructure/database/tenant-context.ts';
import { composeWorkforceRuntime, setActiveWorkforceRuntime, type ControlSource, type WorkforceRuntime } from './compose.ts';
import { NIGHTLY_JOB_ID, scheduleReconciliation, type ReconcileFn } from './reconcile-schedule.ts';
import { redactForAudit } from './redact.ts';
import { RETENTION_JOB_ID, createPgRetentionStore, scheduleRetentionPruning, type RetentionStore } from './retention.ts';
import { createScheduler, type Scheduler } from './scheduler.ts';
import { StoreUnavailableError, type RunStore } from './store.ts';
import { createPgRunStore, type SqlExecutor, type SqlResult } from './pg-store.ts';
import { createPostgresDutyItemClaims, type DutyItemClaims } from './duty-item-claims.ts';
import { runtimeHealth } from './health.ts';
import {COMPLETION_SWEEP_JOB_ID,completionRollout,scheduleCompletionSweep} from '../smart-tasks/completion-sweep.ts';
import { OVERDUE_SWEEP_JOB_ID, scheduleTenantOverdueSweep } from '../smart-tasks/overdue-sweep.ts';
import { buildModelDraft, describeModelDraftProblem, type ModelDraftConfig, type ModelDraftResult } from './model-draft-config.ts';
import { readReasoningEffort } from './model-provider.ts';
import { createPaidPlanEntitlement } from './paid-plan-entitlement.ts';
import { commercialDraftEnvironment, createCommercialRuntimeConfig } from './commercial-runtime-config.ts';
import { CUSTOMER_MEMBERSHIP_SQL } from '../../routes/core/customer-access.ts';
import { isCompanyRole } from '../../routes/company-invitations.ts';
import type { TenantOverdueRunnerDeps } from '../smart-tasks/tenant-overdue-runner.ts';
import { scheduleTeamMorningBrief, TEAM_MORNING_BRIEF_JOB } from './team-morning-brief.ts';
import { QUOTE_REVIEW_SPEC } from '../smart-tasks/review-task-spec.ts';

export type StartupLogger = Pick<Console, 'log' | 'error'>;

/** Every field is optional. An absent field takes its default, described above. */
export interface WorkforceStartupDeps {
  catalogue?: RoleCatalogue;
  store?: RunStore;
  /** Explicit test/host binding for injected run stores. Default production storage uses PostgreSQL claims. */
  dutyClaims?: DutyItemClaims;
  readStore?: ReadStore;
  /** Tenant- and learner-scoped Academy retrieval. Omit until a verified learner context provider is available. */
  courseKnowledgeSearch?: KnowledgeSearchPort;
  /** Trusted native Academy mount configuration, including live learner context. Never populated from request data. */
  publishedAcademy?: PublishedAcademyMountOptions;
  approvalService?: ApprovalServiceLike;
  controls?: ControlSource;
  retentionStore?: RetentionStore & { listCompanyIds(): Promise<string[]> };
  /** No reconciliation engine exists in the repo, so none is scheduled unless this is given. */
  reconcile?: ReconcileFn;
  /** A dry run unless exactly false. */
  retentionDryRun?: boolean;
  /** Explicit trusted server configuration only. No default or inferred subscription entitlement. */
  overdueSweep?: {
    companyDb: SqlExecutor;
    pool: TenantPool;
    enabled: () => boolean;
    authorize: TenantOverdueRunnerDeps['authorize'];
  };
  teamMorningBrief?: { companyDb: SqlExecutor; pool: TenantPool; enabled: () => boolean; listAgents: (companyId:string)=>Promise<readonly import('../roster.ts').RosterAgent[]> };
  /** Same trusted shape for the quote follow-up review (#613), with its own rollout switch. */
  quoteSweep?: {
    companyDb: SqlExecutor;
    pool: TenantPool;
    enabled: () => boolean;
    authorize: TenantOverdueRunnerDeps['authorize'];
  };
  /**
   * Model draft settings. Absent: built from the server environment on the production path (no injected run store),
   * otherwise none. Null: the model stays off.
   */
  modelDraft?: ModelDraftConfig | null;
  /** Server environment for the default model draft settings. Defaults to process.env. */
  env?: Record<string, string | undefined>;
  /**
   * Email delivery for approved team messages. undefined: the production path builds it only when
   * WORKFORCE_CUSTOMER_EMAIL is exactly 'on' (durable outbox over the app's EmailService). null: always off.
   */
  customerEmail?: CustomerEmailSend | null;
  /** Earned-autonomy writer for approved team emails. undefined: the production path uses PostgreSQL. null: off. */
  teamAutonomyEvidence?: TeamAutonomyEvidence | null;
  /** Dispatch check for owner autonomy grants on team emails. undefined: PostgreSQL on the production path. null: off. */
  teamGrant?: TeamGrantConsumer | null;
  now?: () => Date;
  /** How often the scheduler is ticked. Defaults to one minute. */
  tickMs?: number;
  /** Set false to skip the timer. Tests then call scheduler ticks themselves. */
  startTimer?: boolean;
  logger?: StartupLogger;
}

export interface WorkforceStartupResult {
  /** The composed runtime, or null when startup failed closed. */
  runtime: WorkforceRuntime | null;
  /** One reason code when runtime is null, otherwise null. Never a message from a dependency. */
  reason: string | null;
  /** Ids of the jobs registered with the scheduler. */
  jobs: string[];
  /** The scheduler, or null when no job could be scheduled. */
  scheduler: Scheduler | null;
  /** Stops the scheduler timer. Safe to call more than once. */
  stop(): void;
}

const DEFAULT_TICK_MS = 60_000;
const RETRY = { baseMs: 60_000, maxMs: 60 * 60_000, maxAttempts: 5 } as const;

/** A read store whose every method refuses. Read tools then fail closed until a real read store is passed in. */
export function createUnavailableReadStore(): ReadStore {
  const refuse = async (): Promise<never> => {
    throw new StoreUnavailableError('Read store is not configured.');
  };
  return {
    listBookings: refuse,
    getBooking: refuse,
    listInvoices: refuse,
    getInvoice: refuse,
    listPayments: refuse,
  };
}

/** Error text for logs: the code when there is one, otherwise a fixed phrase. No message is logged. */
function reasonOf(err: unknown, fallback: string): string {
  if (err instanceof AiRuntimeError) return err.code;
  if (err instanceof StoreUnavailableError) return 'store_unavailable';
  return fallback;
}

/** The database-backed store and retention store, over the app pool. Throws when the database module cannot load. */
async function pgStores(): Promise<{ store: RunStore; retentionStore: RetentionStore & { listCompanyIds(): Promise<string[]> }; dutyClaims: DutyItemClaims }> {
  const { pool } = await import('../../db.ts');
  const executor: SqlExecutor = {
    query: async (text, values) => (await pool.query(text, [...values])) as unknown as SqlResult,
  };
  return {
    store: createPgRunStore(executor),
    retentionStore: createPgRetentionStore(executor),
    dutyClaims: createPostgresDutyItemClaims(pool as unknown as TenantPool),
  };
}

/**
 * The production read store: invoice, payment and booking reads on the canonical records, tenant-pinned per call
 * over the app pool. Falls back to the unavailable store when the database module cannot load, so read tools fail
 * closed.
 */
async function readStoreDefault(): Promise<ReadStore> {
  const unavailable = createUnavailableReadStore();
  try {
    const { pool } = await import('../../db.ts');
    const { createCanonicalFinanceReadStore } = await import('../tools/canonical-finance-read-store.ts');
    const { createCanonicalBookingReads } = await import('../tools/canonical-booking-read-store.ts');
    const tenantPool = pool as unknown as TenantPool;
    return createCanonicalFinanceReadStore({ pool: tenantPool, bookings: createCanonicalBookingReads({ pool: tenantPool }) });
  } catch {
    return unavailable;
  }
}

/**
 * The production binding for handler-group reads (groups 00 to 04): each call runs in its own withTenant transaction
 * on the restricted desk_app role over the app pool. Undefined when the database module cannot load, so those reads
 * keep refusing.
 */
async function tenantReadsDefault(): Promise<TenantReadBinding | undefined> {
  try {
    const { pool } = await import('../../db.ts');
    const { withTenant } = await import('../../infrastructure/database/tenant-context.ts');
    const tenantPool = pool as unknown as TenantPool;
    return {
      run: (companyId, work) =>
        withTenant(
          tenantPool,
          companyId,
          (client) =>
            work({
              async query(text, values) {
                const result = await client.query<Record<string, unknown>>(text, [...values]);
                // Reads only: the row count is the number of rows returned.
                return { rows: result.rows, rowCount: result.rows.length };
              },
            }),
          { appRole: 'desk_app' },
        ),
    };
  } catch {
    return undefined;
  }
}

/** The production binding for availability.read (tools/tenant-availability-binding.ts). Undefined when a module cannot load, so the group 00 read stays. */
async function availabilityReadsDefault(): Promise<AvailabilityBinding | undefined> {
  try {
    const { pool } = await import('../../db.ts');
    const { createTenantAvailabilityBinding } = await import('../tools/tenant-availability-binding.ts');
    return createTenantAvailabilityBinding({ pool: pool as unknown as TenantPool });
  } catch {
    return undefined;
  }
}

/** Dispatch check for owner autonomy grants on team emails (migration 0096). Null when a module cannot load. */
async function teamGrantDefault(): Promise<TeamGrantConsumer | null> {
  try {
    const { pool } = await import('../../db.ts');
    const { createTeamGrantConsumer } = await import('../../modules/approvals/earned-autonomy-team-grants.ts');
    return createTeamGrantConsumer(pool as unknown as TenantPool);
  } catch {
    return null;
  }
}

/** Earned-autonomy evidence for approved team emails (migration 0087). Null when a module cannot load. */
async function teamAutonomyEvidenceDefault(): Promise<TeamAutonomyEvidence | null> {
  try {
    const { pool } = await import('../../db.ts');
    const { createPostgresTeamAutonomyEvidence } = await import('./team-autonomy-evidence.ts');
    return createPostgresTeamAutonomyEvidence(pool as unknown as TenantPool);
  } catch {
    return null;
  }
}

/**
 * Approved customer email for Agent Teams (#489): the shared pre-send gate, the client address read in its own short
 * tenant transaction, and the durable send record (migration 0085) in front of the app's EmailService. Off unless
 * WORKFORCE_CUSTOMER_EMAIL is exactly 'on'. Null when off or when a module cannot load, so the tool keeps refusing.
 */
async function customerEmailDefault(env: Record<string, string | undefined>): Promise<CustomerEmailSend | null> {
  if (env.WORKFORCE_CUSTOMER_EMAIL !== 'on') return null;
  try {
    const { pool } = await import('../../db.ts');
    const { withTenant } = await import('../../infrastructure/database/tenant-context.ts');
    const { createPostgresPreSendGate } = await import('../../modules/comms/production-presend-gate.ts');
    const { logAuditEvent } = await import('../../services/audit-log.ts');
    const { createEmailServiceSender } = await import('../../modules/comms/email-provider-adapter.ts');
    const { createCustomerEmailSend } = await import('../tools/customer-email.ts');
    const { createPostgresCustomerEmailOutbox, providerFromEmailSender } = await import('../tools/customer-email-outbox.ts');
    const tenantPool = pool as unknown as TenantPool;
    return createCustomerEmailSend({
      transport: createPostgresCustomerEmailOutbox(tenantPool, providerFromEmailSender(await createEmailServiceSender())),
      gate: createPostgresPreSendGate({ pool: tenantPool, write: logAuditEvent }),
      readDb: (companyId, work) => withTenant(tenantPool, companyId, (client) => work({
        async query(text, values) {
          const result = await client.query<Record<string, unknown>>(text, [...values]);
          return { rows: result.rows, rowCount: result.rows.length };
        },
      }), { appRole: 'desk_app' }),
    });
  } catch {
    return null;
  }
}

/**
 * Production uses only explicit commercial configuration, live company entitlement,
 * persisted request policy and tenant credential vault. Legacy fixture mode is not
 * a production fallback. Missing settings or database leave hosted drafts unavailable.
 */
async function modelDraftDefault(env: Record<string, string | undefined>, catalogue: RoleCatalogue): Promise<ModelDraftResult | null> {
  try {
    if(env.WORKFORCE_MODEL_ENABLED!=='true')return {ok:false,problem:'model_disabled'};
    const { pool } = await import('../../db.ts');
    const commercialRuntime=createCommercialRuntimeConfig(env,pool as unknown as TenantPool);
    if(!commercialRuntime)return {ok:false,problem:'commercial_config_missing'};
    const { createPgRoster } = await import('../pg-roster.ts');
    const roster = createPgRoster({ catalogue, db: { query: async (text, values) => (await pool.query(text,[...values])) as unknown as SqlResult } });
    const entitlement = createPaidPlanEntitlement({
      db: { query: async (text, values) => (await pool.query(text, [...values])) as unknown as { rows: Array<Record<string, unknown>> } },
    });
    return buildModelDraft(commercialDraftEnvironment(env), { ...commercialRuntime, pool: pool as unknown as TenantPool, entitlement, redact: (_companyId, text) => redactForAudit(text),
      authorizeActor: async (companyId, actorId) => {
        const result = await pool.query(CUSTOMER_MEMBERSHIP_SQL, [actorId, companyId]);
        return result.rows.length === 1 && isCompanyRole(result.rows[0].role);
      },
      authorizeBusinessActor: async (companyId, actorId) => {
        const result = await pool.query(CUSTOMER_MEMBERSHIP_SQL, [actorId, companyId]);
        return result.rows.length === 1 && ['owner','admin'].includes(result.rows[0].role);
      },
      resolveTeamAgent: async (companyId, actorId, teamId, roleId) => {
        const result = await pool.query(CUSTOMER_MEMBERSHIP_SQL, [actorId, companyId]);
        if (result.rows.length !== 1 || !['owner','admin'].includes(result.rows[0].role)) return null;
        const agents = (await roster.listAgents(companyId)).filter(agent => agent.companyId === companyId && agent.teamId === teamId && agent.roleId === roleId && agent.status === 'active');
        return agents.length === 1 ? agents[0].agentId : null;
      },
    });
  } catch {
    return null;
  }
}

async function approvalDefault(): Promise<ApprovalServiceLike> {
  const approvals = await import('../../modules/approvals/index.ts');
  return new approvals.ApprovalService({ tenant: approvals.poolTenantRunner, redact: approvals.defaultRedact });
}

async function controlsDefault(): Promise<ControlSource> {
  const admin = await import('./workforce-admin-routes.ts');
  const holder = admin.workforceControls;
  return {
    state: () => holder.state,
    replace: (next) => {
      holder.state = next;
    },
  };
}

/**
 * Composes the runtime and starts the scheduler. Never throws: every failure is returned as a reason, and no
 * runtime is registered for the health route then.
 */
export async function startWorkforceRuntime(deps: WorkforceStartupDeps = {}): Promise<WorkforceStartupResult> {
  const logger: StartupLogger = deps.logger ?? console;
  const now = deps.now ?? (() => new Date());
  const jobs: string[] = [];
  let scheduler: Scheduler | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  const stop = (): void => {
    stopped = true;
    if (timer !== null) clearInterval(timer);
    timer = null;
  };

  let reason: string | null = null;
  let runtime: WorkforceRuntime | null = null;
  let modelLine = 'AI model NOT CONFIGURED: model runs cannot start';
  let emailLine = 'Agent Team customer email OFF: the runtime did not start';

  try {
    // Resolve the stores. A default that cannot load leaves the run store unset, which fails closed below.
    let store = deps.store;
    let retentionStore = deps.retentionStore;
    let dutyClaims = deps.dutyClaims;
    if (store === undefined || retentionStore === undefined) {
      try {
        const pg = await pgStores();
        store = store ?? pg.store;
        retentionStore = retentionStore ?? pg.retentionStore;
        // A production run store must always share the durable claim backend.
        // Never replace it with process-local claims, even if a caller injects a different adapter.
        if (deps.store === undefined) dutyClaims = pg.dutyClaims;
      } catch {
        if (store === undefined) reason = 'store_unavailable';
      }
    }

    const catalogue = deps.catalogue ?? getActiveCatalogue();
    if (reason === null && catalogue === undefined) reason = 'catalogue_unavailable';

    // Scheduler and nightly jobs. Retention does not need the runtime, so it is scheduled even when composition fails.
    const sched = createScheduler({ now: () => now().getTime(), retry: RETRY });
    scheduler = sched;
    if (retentionStore !== undefined) {
      const retention = retentionStore;
      scheduleRetentionPruning({
        schedule: sched.schedule,
        store: retention,
        listCompanyIds: () => retention.listCompanyIds(),
        now,
        dryRun: deps.retentionDryRun,
      });
      jobs.push(RETENTION_JOB_ID);
    }
    const reconciler =
      deps.reconcile === undefined
        ? null
        : scheduleReconciliation({ schedule: sched.schedule, reconcile: deps.reconcile, now: () => now().getTime() });
    if (reconciler !== null) jobs.push(NIGHTLY_JOB_ID);

    if (reason === null && catalogue !== undefined && store !== undefined) {
      const approvalService = deps.approvalService ?? (await approvalDefault());
      const controls = deps.controls ?? (await controlsDefault());
      let modelDraft: ModelDraftConfig | undefined;
      if (deps.modelDraft !== undefined) {
        modelDraft = deps.modelDraft ?? undefined;
        if (modelDraft !== undefined) modelLine = 'AI model settings found: Assistant and Agent Teams AI is for paid-plan businesses only';
      } else if (deps.store === undefined) {
        const built = await modelDraftDefault(deps.env ?? process.env, catalogue);
        if (built === null) modelLine = 'AI model NOT CONFIGURED (model_settings_unavailable)';
        else if (built.ok === false) modelLine = `AI model NOT CONFIGURED: ${describeModelDraftProblem(built.problem)}`;
        else {
          modelDraft = built.draft;
          modelLine = 'AI model settings found: Assistant and Agent Teams AI is for paid-plan businesses only';
        }
      }
      // The provider checks the effort only when called, so name it here: a value this model does not take
      // makes every call fail as unavailable even though startup reports the model as configured.
      const effort = modelDraft?.env ? readReasoningEffort(modelDraft.env) : undefined;
      if (effort) modelLine += `; reasoning effort ${effort} (if every AI call fails as unavailable, check that this model accepts it)`;
      let customerEmail: CustomerEmailSend | null = null;
      if (deps.customerEmail !== undefined) customerEmail = deps.customerEmail;
      else if (deps.store === undefined) customerEmail = await customerEmailDefault(deps.env ?? process.env);
      emailLine = customerEmail === null
        ? 'Agent Team customer email OFF: approved messages are not sent (set WORKFORCE_CUSTOMER_EMAIL=on to send)'
        : 'Agent Team customer email ON: approved messages are sent once, with a durable send record';
      let teamAutonomyEvidence: TeamAutonomyEvidence | null = null;
      if (deps.teamAutonomyEvidence !== undefined) teamAutonomyEvidence = deps.teamAutonomyEvidence;
      else if (deps.store === undefined && customerEmail !== null) teamAutonomyEvidence = await teamAutonomyEvidenceDefault();
      let teamGrant: TeamGrantConsumer | null = null;
      if (deps.teamGrant !== undefined) teamGrant = deps.teamGrant;
      else if (deps.store === undefined && customerEmail !== null) teamGrant = await teamGrantDefault();
      let courseKnowledgeSearch = deps.courseKnowledgeSearch;
      if (deps.publishedAcademy !== undefined) {
        // A failed curriculum mount must not prevent unrelated business operations.
        // Do not fall back to a stale/injected port when a mount was explicitly requested.
        courseKnowledgeSearch = undefined;
        try {
          const academy = await mountPublishedAcademy(deps.publishedAcademy);
          courseKnowledgeSearch = academy.knowledgeSearch;
        } catch {
          logger.error('Published Academy mount unavailable; course knowledge disabled');
        }
      }
      runtime = composeWorkforceRuntime({
        store,
        ...(teamAutonomyEvidence !== null ? { teamAutonomyEvidence } : {}),
        ...(teamGrant !== null ? { teamGrant } : {}),
        ...(customerEmail !== null ? { customerEmail } : {}),
        ...(dutyClaims !== undefined ? { dutyClaims } : {}),
        catalogue,
        approvalService,
        // Only the production path (no injected run store) gets database reads; injected stores keep reads unavailable.
        readStore: deps.readStore ?? (deps.store === undefined ? await readStoreDefault() : createUnavailableReadStore()),
        ...(courseKnowledgeSearch ? { courseKnowledgeSearch } : {}),
        // Handler-group reads get a tenant-pinned executor on the production path only, as above.
        tenantReads: deps.store === undefined ? await tenantReadsDefault() : undefined,
        // Canonical availability owns its own tenant transaction.
        availabilityReads: deps.store === undefined ? await availabilityReadsDefault() : undefined,
        redact: redactForAudit,
        controls,
        now,
        onRunFinished: reconciler === null ? undefined : (companyId, runId) => reconciler.runAfterRun(companyId, runId),
        ...(modelDraft !== undefined ? { modelDraft } : {}),
      });
    }
  } catch (err) {
    reason = reasonOf(err, 'compose_failed');
    runtime = null;
  }

  // Use the one existing scheduler and timer. Do not start automation on an
  // uncomposed runtime or invent entitlement when the trusted policy is absent.
  if (runtime !== null && scheduler !== null && deps.overdueSweep !== undefined) {
    try {
      const config = deps.overdueSweep;
      if (!config || typeof config.enabled !== 'function' || typeof config.authorize !== 'function' ||
          typeof config.companyDb?.query !== 'function' || typeof config.pool?.connect !== 'function') {
        throw Error('overdue_sweep_config_invalid');
      }
      scheduleTenantOverdueSweep({
        schedule: scheduler.schedule,
        companyDb: config.companyDb,
        enabled: () => !stopped && config.enabled() === true,
        deps: {
          pool: config.pool,
          now: () => now().getTime(),
          authorize: config.authorize,
        },
        report: result => logger.log(`[workforce] overdue sweep ${JSON.stringify(result)}`),
      });
      jobs.push(OVERDUE_SWEEP_JOB_ID);
    } catch {
      // Optional automation failure cannot disable unrelated reactive work.
      logger.error('[workforce] overdue_sweep_not_configured');
    }
  }

  // The quote follow-up review is a second job on the same scheduler and timer.
  if (runtime !== null && scheduler !== null && deps.quoteSweep !== undefined) {
    try {
      const config = deps.quoteSweep;
      if (!config || typeof config.enabled !== 'function' || typeof config.authorize !== 'function' ||
          typeof config.companyDb?.query !== 'function' || typeof config.pool?.connect !== 'function') {
        throw Error('quote_sweep_config_invalid');
      }
      scheduleTenantOverdueSweep({
        schedule: scheduler.schedule,
        companyDb: config.companyDb,
        enabled: () => !stopped && config.enabled() === true,
        deps: {
          pool: config.pool,
          now: () => now().getTime(),
          authorize: config.authorize,
        },
        report: result => logger.log(`[workforce] quote sweep ${JSON.stringify(result)}`),
        spec: QUOTE_REVIEW_SPEC,
      });
      jobs.push(QUOTE_REVIEW_SPEC.sweepJobId);
    } catch {
      logger.error('[workforce] quote_sweep_not_configured');
    }
  }

  // Only explicitly opted-in canonical definitions qualify in the shared sweep.
  if(runtime!==null&&scheduler!==null&&deps.overdueSweep!==undefined&&completionRollout(deps.env??process.env).length>0){
    const env=deps.env??process.env;
    try{
      if(typeof deps.overdueSweep.pool?.connect!=='function')throw Error('completion_sweep_pool_invalid');
      scheduleCompletionSweep({schedule:scheduler.schedule,pool:deps.overdueSweep.pool,now:()=>now().getTime(),
        companies:()=>stopped?[]:completionRollout(env),
        report:counts=>logger.log(`[workforce] completion sweep ${JSON.stringify(counts)}`)});
      jobs.push(COMPLETION_SWEEP_JOB_ID);
    }catch{logger.error('[workforce] completion_sweep_not_configured');}
  }

  if(runtime!==null&&scheduler!==null&&deps.teamMorningBrief){
    try{
      const cfg=deps.teamMorningBrief;
      scheduleTeamMorningBrief({...cfg,runtime,schedule:scheduler.schedule,now,enabled:()=>!stopped&&cfg.enabled()===true});
      jobs.push(TEAM_MORNING_BRIEF_JOB);
    }catch{logger.error('[workforce] team_morning_brief_not_configured');}
  }

  setActiveWorkforceRuntime(runtime);

  if (jobs.length > 0 && scheduler !== null && deps.startTimer !== false) {
    const tick = scheduler;
    timer = setInterval(() => {
      tick.tick().catch(() => undefined);
    }, deps.tickMs ?? DEFAULT_TICK_MS);
    timer.unref?.();
  }

  const health = runtimeHealth(runtime);
  if (runtime !== null) {
    logger.log(`[workforce] runtime composed; health ${health.status.toUpperCase()}`);
  } else {
    logger.error(`[workforce] runtime not composed (${reason ?? 'unknown'}); health NOT_READY`);
  }
  logger.log(`[workforce] ${modelLine}`);
  logger.log(`[workforce] ${emailLine}`);
  logger.log(`[workforce] scheduled jobs: ${jobs.length > 0 ? jobs.join(', ') : 'none'}`);

  return { runtime, reason: runtime === null ? reason : null, jobs, scheduler, stop };
}
