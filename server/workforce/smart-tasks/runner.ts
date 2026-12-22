/**
 * The Smart Task runner (#613). One call runs one trigger through one task, step by step:
 *
 * 1. Refuse a task that is not active, a trigger of the wrong kind, or facts that name another company.
 * 2. Claim the run key, so a replayed event or a scheduler retry is reported as a duplicate and does nothing.
 * 3. Check the task's conditions. If they fail the run is skipped: no step runs and no model is called.
 * 4. Run the steps in order. Actions go through the ActionPort with an idempotency key per step and bounded
 *    retries. An `approval` action stops the run at awaiting_approval; resumeSmartTask continues it after a person
 *    decides. An AI step is called only when its own `when` holds, sees only its listed inputs, must reserve its
 *    token budget first, and must return exactly its output fields; otherwise it falls back.
 * 5. Failures, time-outs and AI fallbacks to a person raise the task's escalation.
 *
 * The receipt records what happened (step outcomes, AI calls, tokens) without the facts or outputs themselves.
 * Pure orchestration: every side effect goes through the ports, and time comes from `now`.
 */
import { actionSpec } from './actions.ts';
import { classifyEnquiryForRouting } from '../../modules/comms/receptionist-rules.ts';
import { sameApprovalInput } from './approval-binding.ts';
import { checkAll, readPath } from './conditions.ts';
import { runKey as makeRunKey } from './triggers.ts';
import type { AiOutputType, AiStep, Facts, RunState, Scalar, SmartTask, Step, TriggerKind } from './types.ts';
import { compactText } from '../runtime/question-trim.ts';

export interface ActionRequest {
  companyId: string;
  taskId: string;
  runKey: string;
  stepId: string;
  action: string;
  input: Readonly<Record<string, Scalar>>;
  idempotencyKey: string;
  /** True only when a person approved this exact step through resumeSmartTask. */
  approved: boolean;
}
export type ActionResult = { ok: true; output?: Readonly<Record<string, unknown>> } | { ok: false; error: string; retryable: boolean };
export interface ActionPort {
  perform(request: ActionRequest): Promise<ActionResult>;
}

export interface AiRequest {
  companyId: string;
  taskId: string;
  stepId: string;
  purpose: AiStep['purpose'];
  instruction: string;
  input: Readonly<Record<string, unknown>>;
  output: AiStep['output'];
  maxTokens: number;
}
export type AiResult = { ok: true; output: unknown; tokensUsed: number } | { ok: false; error: string };
export interface AiPort {
  complete(request: AiRequest): Promise<AiResult>;
}

/** Reserve before a model call, settle after with what was used. A refused reservation means no call. */
export interface TokenBudget {
  reserve(companyId: string, tokens: number): boolean;
  settle(companyId: string, reserved: number, used: number): void;
}

/** Remembers run keys. claim() is true only the first time a key is seen. */
export interface RunClaims {
  claim(key: string): boolean | Promise<boolean>;
}

/** Invocation-scoped checkpoint hooks; errors abort rather than being converted into retries. */
export interface StepJournal {
  runKey: string;
  beginStep(index: number): Promise<void>;
  completeStep(index: number): Promise<void>;
}

export interface RunnerDeps {
  actions: ActionPort;
  ai?: AiPort;
  budget?: TokenBudget;
  claims: RunClaims;
  journal?: StepJournal;
  now: () => number;
}

export interface TriggerInput {
  kind: TriggerKind;
  /** A stable reference for this firing: the event id, the schedule slot, the webhook delivery id. */
  ref: string;
  facts: Facts;
}

export type StepStatus = 'done' | 'skipped' | 'failed' | 'fallback' | 'stopped' | 'awaiting_approval' | 'denied';
export interface StepRecord {
  stepId: string;
  kind: Step['kind'];
  status: StepStatus;
  attempts?: number;
  tokensUsed?: number;
  error?: string;
}

export type RunOutcome = RunState | 'skipped' | 'duplicate' | 'refused';

export interface SmartTaskReceipt {
  runKey: string;
  companyId: string;
  taskId: string;
  taskVersion: string;
  trigger: TriggerKind;
  outcome: RunOutcome;
  reason?: string;
  steps: StepRecord[];
  aiCalls: number;
  tokensUsed: number;
  escalated: boolean;
  startedAt: number;
  endedAt: number;
  /** Present only while awaiting approval: the step and the exact input a person is asked to approve. */
  pending?: { stepId: string; action: string; input: Readonly<Record<string, Scalar>> };
}

/** What resumeSmartTask needs to carry on. Kept by the caller next to the approval request; holds step outputs. */
export interface PausedRun {
  receipt: SmartTaskReceipt;
  facts: Facts;
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  nextStep: number;
  elapsedMs: number;
}

export type RunResult = { receipt: SmartTaskReceipt; paused?: PausedRun };

export function createMemoryRunClaims(): RunClaims {
  const seen = new Set<string>();
  return { claim: (key) => (seen.has(key) ? false : (seen.add(key), true)) };
}

function isScalar(v: unknown): v is Scalar {
  return typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean';
}

/** True when `value` is an object with exactly the declared fields, each of the declared type. */
export function matchesOutput(value: unknown, schema: Readonly<Record<string, AiOutputType>>): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== Object.keys(schema).length) return false;
  for (const [key, type] of Object.entries(schema)) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) return false;
    const v = (value as Record<string, unknown>)[key];
    if (typeof type === 'string') {
      if (type === 'number' ? !(typeof v === 'number' && Number.isFinite(v)) : typeof v !== type) return false;
    } else if (typeof v !== 'string' || !type.enum.includes(v)) return false;
  }
  return true;
}

export async function runSmartTask(task: SmartTask, trigger: TriggerInput, deps: RunnerDeps): Promise<RunResult> {
  const startedAt = deps.now();
  const receipt: SmartTaskReceipt = {
    runKey: deps.journal?.runKey ?? makeRunKey(task, trigger.kind, trigger.ref),
    companyId: task.companyId,
    taskId: task.id,
    taskVersion: task.version,
    trigger: trigger.kind,
    outcome: 'running',
    steps: [],
    aiCalls: 0,
    tokensUsed: 0,
    escalated: false,
    startedAt,
    endedAt: startedAt,
  };
  const end = (outcome: RunOutcome, reason?: string): RunResult => {
    receipt.outcome = outcome;
    if (reason) receipt.reason = reason;
    receipt.endedAt = deps.now();
    return { receipt };
  };

  if (task.state !== 'active') return end('refused', 'task_not_active');
  if (trigger.kind !== 'manual' && trigger.kind !== task.trigger.type) return end('refused', 'trigger_mismatch');
  if (typeof trigger.ref !== 'string' || trigger.ref.length === 0 || trigger.ref.length > 200) return end('refused', 'trigger_ref_invalid');
  const factCompany = readPath(trigger.facts, 'companyId');
  if (factCompany !== undefined && factCompany !== task.companyId) return end('refused', 'company_mismatch');
  if (!(await deps.claims.claim(receipt.runKey))) return end('duplicate');

  if (!checkAll({ ...trigger.facts, steps: {} }, task.conditions)) return end('skipped', 'conditions_not_met');

  return continueRun(task, deps, { receipt, facts: trigger.facts, outputs: {}, nextStep: 0, elapsedMs: 0 }, null);
}

/**
 * Carries on a run that stopped at awaiting_approval. A denial cancels the run. A task paused or cancelled since
 * cancels it too, so switching a task off stops runs that were waiting.
 */
export async function resumeSmartTask(task: SmartTask, paused: PausedRun, decision: { approved: boolean }, deps: RunnerDeps): Promise<RunResult> {
  if (deps.journal) throw new Error('durable_approval_resume_not_configured');
  const receipt: SmartTaskReceipt = { ...paused.receipt, steps: [...paused.receipt.steps] };
  delete receipt.pending;
  const pending = paused.receipt.pending;
  const stepId = pending?.stepId;
  const last = receipt.steps[receipt.steps.length - 1];
  const finish = (reason: string): RunResult => {
    if (last && last.stepId === stepId) receipt.steps[receipt.steps.length - 1] = { ...last, status: 'denied' };
    receipt.outcome = 'cancelled';
    receipt.reason = reason;
    receipt.endedAt = deps.now();
    return { receipt };
  };
  if (paused.receipt.outcome !== 'awaiting_approval' || !stepId) {
    receipt.endedAt = deps.now();
    return { receipt: { ...receipt, outcome: 'refused', reason: 'not_awaiting_approval' } };
  }
  if (task.companyId !== paused.receipt.companyId || task.id !== paused.receipt.taskId || task.version !== paused.receipt.taskVersion) {
    return finish('task_changed');
  }
  if (task.state !== 'active') return finish('task_not_active');
  if (decision.approved !== true) return finish('approval_denied');
  const step = Number.isInteger(paused.nextStep) && paused.nextStep >= 0 ? task.steps[paused.nextStep] : undefined;
  if (!pending || !step || step.kind !== 'action' || step.id !== stepId || step.action !== pending.action ||
      actionSpec(step.action)?.risk !== 'approval' || last?.stepId !== stepId || last.status !== 'awaiting_approval') {
    return finish('approval_step_changed');
  }
  if (!checkAll({ ...paused.facts, steps: {} }, task.conditions)) return finish('approval_conditions_changed');
  receipt.steps.pop();
  return continueRun(task, deps, { ...paused, receipt }, pending);
}

async function continueRun(task: SmartTask, deps: RunnerDeps, state: PausedRun, approvedPending: NonNullable<SmartTaskReceipt['pending']> | null): Promise<RunResult> {
  const { receipt, facts } = state;
  const outputs: Record<string, Readonly<Record<string, unknown>>> = { ...state.outputs };
  const resumedAt = deps.now();
  const elapsed = () => state.elapsedMs + (deps.now() - resumedAt);
  const scope = () => ({ ...facts, steps: outputs });

  const escalate = async (reason: string) => {
    const result = await deps.actions.perform({
      companyId: task.companyId,
      taskId: task.id,
      runKey: receipt.runKey,
      stepId: 'escalation',
      action: task.escalation.action,
      input: { taskName: task.name, reason },
      idempotencyKey: `${receipt.runKey}#escalation`,
      approved: false,
    });
    // A lost escalation response can hide a committed effect, just like a normal step.
    if (deps.journal && result.ok === false && result.retryable) throw new Error('durable_escalation_outcome_uncertain');
    receipt.escalated = result.ok;
  };
  const end = async (outcome: RunState, reason?: string, escalateReason?: string): Promise<RunResult> => {
    if (escalateReason) await escalate(escalateReason);
    receipt.outcome = outcome;
    if (reason) receipt.reason = reason;
    receipt.endedAt = deps.now();
    return { receipt };
  };

  for (let i = state.nextStep; i < task.steps.length; i += 1) {
    const step = task.steps[i];
    if (deps.journal) await deps.journal.beginStep(i);
    if (elapsed() > task.timeoutMs) return end('failed', 'timeout', 'The task ran past its time limit.');

    if (step.kind === 'stop_if') {
      if (checkAll(scope(), step.when)) {
        receipt.steps.push({ stepId: step.id, kind: step.kind, status: 'stopped' });
        if (deps.journal) await deps.journal.completeStep(i);
        return end(step.outcome, `stopped_at_${step.id}`);
      }
      receipt.steps.push({ stepId: step.id, kind: step.kind, status: 'skipped' });
      if (deps.journal) await deps.journal.completeStep(i);
      continue;
    }

    if (step.when && !checkAll(scope(), step.when)) {
      if (approvedPending && i === state.nextStep) {
        receipt.steps.push({ stepId: step.id, kind: step.kind, status: 'denied' });
        return end('cancelled', 'approval_conditions_changed');
      }
      receipt.steps.push({ stepId: step.id, kind: step.kind, status: 'skipped' });
      if (deps.journal) await deps.journal.completeStep(i);
      continue;
    }

    if (step.kind === 'ai') {
      // The canonical enquiry template shares the receptionist's exact-intent recognizer.
      // This is a classification result only; the existing staff-task action remains the effect owner.
      if (task.templateId === 'new-enquiry-routing' && task.id === 'new-enquiry-routing' &&
          task.trigger.type === 'event' && task.trigger.event === 'message.received' &&
          step.id === 'classify' && step.purpose === 'classify' &&
          step.inputs.length === 2 && step.inputs[0] === 'message.subject' && step.inputs[1] === 'message.preview' &&
          Object.keys(step.output).length === 1 && Object.hasOwn(step.output, 'category')) {
        const category = classifyEnquiryForRouting(readPath(scope(), 'message.subject'), readPath(scope(), 'message.preview'));
        const output = { category };
        if (category !== null && matchesOutput(output, step.output)) {
          outputs[step.id] = output;
          receipt.steps.push({ stepId: step.id, kind: 'ai', status: 'done', tokensUsed: 0 });
          if (deps.journal) await deps.journal.completeStep(i);
          continue;
        }
      }
      if (deps.journal) throw new Error('durable_ai_not_configured');
      const record: StepRecord = { stepId: step.id, kind: 'ai', status: 'fallback' };
      receipt.steps.push(record);
      const fallback = async (error: string): Promise<RunResult | null> => {
        record.error = error;
        if (step.fallback === 'skip') return null;
        return end('completed', `ai_fallback_${step.id}`, 'The task needs a person to decide a step it could not settle.');
      };
      if (!deps.ai || !deps.budget) {
        const stop = await fallback('ai_unavailable');
        if (stop) return stop;
        continue;
      }
      if (!deps.budget.reserve(task.companyId, step.maxTokens)) {
        const stop = await fallback('budget_exhausted');
        if (stop) return stop;
        continue;
      }
      const input: Record<string, unknown> = {};
      // #710 question trimming: missing or blank inputs are left out and text is compacted before the call.
      for (const path of step.inputs) {
        const raw = readPath(scope(), path);
        const value = typeof raw === 'string' ? compactText(raw) : raw;
        if (value === undefined || value === null || value === '') continue;
        input[path] = value;
      }
      receipt.aiCalls += 1;
      let result: AiResult;
      try {
        result = await deps.ai.complete({
          companyId: task.companyId,
          taskId: task.id,
          stepId: step.id,
          purpose: step.purpose,
          instruction: step.instruction,
          input,
          output: step.output,
          maxTokens: step.maxTokens,
        });
      } catch {
        result = { ok: false, error: 'ai_error' };
      }
      const used = result.ok ? Math.max(0, Math.floor(result.tokensUsed)) : 0;
      deps.budget.settle(task.companyId, step.maxTokens, used);
      record.tokensUsed = used;
      receipt.tokensUsed += used;
      if (result.ok !== true) {
        const stop = await fallback((result as { error: string }).error);
        if (stop) return stop;
        continue;
      }
      if (!matchesOutput(result.output, step.output)) {
        const stop = await fallback('ai_output_invalid');
        if (stop) return stop;
        continue;
      }
      outputs[step.id] = result.output as Record<string, unknown>;
      record.status = 'done';
      continue;
    }

    // An action step.
    const spec = actionSpec(step.action);
    if (!spec) {
      receipt.steps.push({ stepId: step.id, kind: 'action', status: 'failed', error: 'action_not_allowed' });
      return end('failed', 'action_not_allowed', 'The task named an action it is not allowed to take.');
    }
    const input: Record<string, Scalar> = {};
    for (const [key, ref] of Object.entries(step.input ?? {})) {
      const value = 'literal' in ref ? ref.literal : readPath(scope(), ref.fact);
      if (value === undefined || value === null) continue;
      if (!isScalar(value)) {
        receipt.steps.push({ stepId: step.id, kind: 'action', status: 'failed', error: 'input_not_plain' });
        return end('failed', 'input_not_plain', 'The task could not build the input for one of its steps.');
      }
      input[key] = value;
    }
    const approved = approvedPending !== null && i === state.nextStep;
    if (approved && (step.id !== approvedPending.stepId || step.action !== approvedPending.action ||
        spec.risk !== 'approval' || !sameApprovalInput(approvedPending.input, input))) {
      receipt.steps.push({ stepId: step.id, kind: 'action', status: 'denied' });
      return end('cancelled', 'approval_input_changed');
    }
    if (spec.risk === 'approval' && !approved) {
      if (deps.journal) throw new Error('durable_approval_not_configured');
      receipt.steps.push({ stepId: step.id, kind: 'action', status: 'awaiting_approval' });
      receipt.outcome = 'awaiting_approval';
      receipt.pending = Object.freeze({ stepId: step.id, action: step.action, input: Object.freeze({ ...input }) });
      receipt.endedAt = deps.now();
      return { receipt, paused: { receipt, facts, outputs, nextStep: i, elapsedMs: elapsed() } };
    }

    let attempts = 0;
    let result: ActionResult = { ok: false, error: 'not_run', retryable: true };
    while (attempts < task.maxAttempts) {
      attempts += 1;
      try {
        result = await deps.actions.perform({
          companyId: task.companyId,
          taskId: task.id,
          runKey: receipt.runKey,
          stepId: step.id,
          action: step.action,
          input,
          idempotencyKey: `${receipt.runKey}#${step.id}`,
          approved,
        });
      } catch (error) {
        if (deps.journal) throw error;
        result = { ok: false, error: 'action_error', retryable: true };
      }
      if (deps.journal && result.ok === false && result.retryable) throw new Error('durable_action_outcome_uncertain');
      if (result.ok === true || !(result as { retryable: boolean }).retryable) break;
    }
    if (result.ok !== true) {
      receipt.steps.push({ stepId: step.id, kind: 'action', status: 'failed', attempts, error: (result as { error: string }).error });
      return end('failed', `action_failed_${step.id}`, 'A step of the task failed after its retries.');
    }
    outputs[step.id] = (result as { output?: Readonly<Record<string, unknown>> }).output ?? {};
    receipt.steps.push({ stepId: step.id, kind: 'action', status: 'done', attempts });
    if (deps.journal) await deps.journal.completeStep(i);
  }
  return end('completed');
}
