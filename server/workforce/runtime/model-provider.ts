// #710: text-only model transport. Runtime must supply server-derived tenant scope,
// scoped context/redaction and a durable budget port. This module never executes tools.
import { ProviderCircuitBreaker } from './provider-circuit.ts';
import {planContextBudget,readContextWindow} from '../../intelligence/context-budget.ts';
import { conservativeInputTokens, minimizeContext, validRequestTokenPolicy, type TokenPolicyResolver, type RequestTokenPolicy } from './domain-token-policy.ts';
import { validOptionalContext } from './question-trim.ts';
export const MODEL_PROVIDER_VERSION = 'workforce-model-v1' as const;
const ENDPOINT = 'https://api.openai.com/v1/chat/completions';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_INPUT_BYTES = 12000;
const MAX_OUTPUT_TOKENS = 2048;
const MAX_ATTEMPTS = 2;
// Outage breaker, keyed by the validated company id so one company's failures never block
// another's calls. Only a transport outage counts (5xx, timeout, network error); a rate limit,
// quota or other 4xx refusal is an answer from the provider, not an outage. After 3 outages in
// a row the company's calls fail fast as 'unavailable' with no budget reservation for 60
// seconds; then one probe at a time goes through. Used only with the real transport; a caller
// that injects its own fetch (tests, harnesses) gets no breaker unless it passes one.
const circuitId = (companyId: string) => 'openai-chat:' + companyId;
const SHARED_CIRCUIT = new ProviderCircuitBreaker();
const probing = new WeakMap<ProviderCircuitBreaker, Set<string>>();
// Optional reasoning effort for reasoning models (for example gpt-6-luna). Their hidden
// reasoning tokens count against max_completion_tokens, so a lower effort keeps short
// drafts from ending with finish_reason "length". Unset sends nothing, which keeps
// non-reasoning models unchanged; an unknown value keeps the adapter off.
const REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);
/** Reads WORKFORCE_MODEL_REASONING_EFFORT: undefined when unset, null when not an allowed value. */
export function readReasoningEffort(env: Record<string, string | undefined>): string | undefined | null {
  const value = env.WORKFORCE_MODEL_REASONING_EFFORT?.trim().toLowerCase();
  if (!value) return undefined;
  return REASONING_EFFORTS.has(value) ? value : null;
}
export type Usage = { inputTokens: number; outputTokens: number; totalTokens: number };
// The trusted runtime persists one callId per logical model turn before dispatch.
/**
 * optionalContext: earlier turns or other context the request can do without, most useful first.
 * Each fragment is redacted and added whole, in order, only while the input still fits every cap
 * (#710 question trimming). The prompt itself is always sent in full or the call is refused.
 */
export type ModelRequest = { companyId: string; runId: string; callId: string; system: string; prompt: string; maxOutputTokens: number; optionalContext?: readonly string[] };
export type Reservation = { companyId: string; runId: string; callId: string; model: string; attempt: number; maxInputTokens: number; maxOutputTokens: number };
export type Receipt = { outcome: 'success' | 'rate_limited' | 'unavailable' | 'invalid_response' | 'usage_exceeded' | 'incomplete'; usage: Usage | null };
export interface ModelBudgetPort {
  // Atomically reserve priced worst-case tokens/spend before EACH attempt. Uniqueness:
  // (companyId, runId, callId, attempt), including settled attempts. Never issue a second
  // reservation or settlement handle for an existing key. Null means denied.
  reserve(input: Reservation): Promise<{ settle(receipt: Receipt): Promise<void> } | null>;
}
export type ModelFailure = 'invalid_input' | 'redaction_failed' | 'budget_exhausted' | 'budget_unavailable' | 'rate_limited' | 'unavailable' | 'invalid_response' | 'usage_exceeded' | 'incomplete';
export type ModelResult = { ok: true; text: string; usage: Usage } | { ok: false; reason: ModelFailure };
export interface ModelProvider {
  readonly version: typeof MODEL_PROVIDER_VERSION;
  readonly model: string;
  complete(request: ModelRequest): Promise<ModelResult>;
}
export interface ModelDeps {
  budget: ModelBudgetPort;
  /** Trusted persisted run/call identity resolver; never accepts a client-supplied field or cap. */
  resolveTokenPolicy?: TokenPolicyResolver;
  /** Trusted runtime rechecks authority after the durable reservation and immediately before transport. */
  beforeDispatch?: (companyId: string, runId: string, callId: string) => Promise<boolean>;
  redact(companyId: string, text: string): Promise<string> | string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Provider outage breaker. Defaults to the process-wide one when fetch is not injected; null turns it off. */
  circuit?: ProviderCircuitBreaker | null;
}
function fail(reason: ModelFailure): ModelResult { return { ok: false, reason }; }
function count(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
function usageOf(value: unknown): Usage | null {
  if (!value || typeof value !== 'object') return null;
  const u = value as Record<string, unknown>;
  if (!count(u.prompt_tokens) || !count(u.completion_tokens) || !count(u.total_tokens) || u.prompt_tokens + u.completion_tokens !== u.total_tokens) return null;
  return { inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens, totalTokens: u.total_tokens };
}
function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
export function createOpenAIModelProvider(env: Record<string, string | undefined>, deps: ModelDeps): ModelProvider | null {
  if (env.WORKFORCE_MODEL_ENABLED !== 'true') return null;
  const key = env.WORKFORCE_OPENAI_API_KEY?.trim(), model = env.WORKFORCE_OPENAI_MODEL?.trim();
  const timeoutMs = Number(env.WORKFORCE_MODEL_TIMEOUT_MS ?? '10000');
  const reasoningEffort = readReasoningEffort(env);
  const contextWindow=readContextWindow(env.WORKFORCE_OPENAI_CONTEXT_WINDOW_TOKENS);
  if (reasoningEffort === null || contextWindow===null) return null;
  if (!key || !model || !/^[A-Za-z0-9._:-]{1,128}$/.test(model) || !Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000 || typeof deps?.budget?.reserve !== 'function' || typeof deps?.redact !== 'function') return null;
  if (env.WORKFORCE_MODEL_DOMAIN_POLICY_REQUIRED === 'true' && typeof deps.resolveTokenPolicy !== 'function') return null;
  const transport = deps.fetch ?? fetch;
  const circuit = deps.circuit !== undefined ? deps.circuit : deps.fetch ? null : SHARED_CIRCUIT;
  const sleep = deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  return Object.freeze({
    version: MODEL_PROVIDER_VERSION, model,
    async complete(request: ModelRequest): Promise<ModelResult> {
      if (!request || typeof request.companyId !== 'string' || !UUID.test(request.companyId) || typeof request.callId !== 'string' || !UUID.test(request.callId) || typeof request.runId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(request.runId) || typeof request.system !== 'string' || typeof request.prompt !== 'string' || !request.prompt.trim() || !count(request.maxOutputTokens) || request.maxOutputTokens < 1 || request.maxOutputTokens > MAX_OUTPUT_TOKENS) return fail('invalid_input');
      if (request.optionalContext !== undefined && !validOptionalContext(request.optionalContext)) return fail('invalid_input');
      const companyId = request.companyId.toLowerCase(), runId = request.runId, callId = request.callId.toLowerCase();
      // Copy before any await so a caller cannot change the fragments mid-call.
      const optional = Object.freeze([...(request.optionalContext ?? [])]);
      let maxOutputTokens = request.maxOutputTokens;
      const identity = Object.freeze({companyId,runId,callId});
      let limits: RequestTokenPolicy | null = null;
      if (deps.resolveTokenPolicy) {
        try {
          const resolved = await deps.resolveTokenPolicy(identity);
          if (!validRequestTokenPolicy(resolved)) return fail('invalid_input');
          limits = Object.freeze({...resolved});
          maxOutputTokens = Math.min(maxOutputTokens,limits.maxOutputTokens);
        } catch { return fail('unavailable'); }
      }
      let system: string, prompt: string;
      try { system = await deps.redact(companyId, request.system); prompt = await deps.redact(companyId, request.prompt); }
      catch { return fail('redaction_failed'); }
      if (typeof system !== 'string' || typeof prompt !== 'string' || !prompt.trim()) return fail('redaction_failed');
      if (optional.length > 0) {
        const fragments: string[] = [];
        try { for (const fragment of optional) fragments.push(await deps.redact(companyId, fragment)); }
        catch { return fail('redaction_failed'); }
        if (!fragments.every(f => typeof f === 'string')) return fail('redaction_failed');
        // The tightest input room left by the byte limit, the request's token cap, its total cap and the
        // model window. Optional fragments are added whole only while they fit; none are cut.
        let room = MAX_INPUT_BYTES + 256;
        if (limits) room = Math.min(room, limits.maxInputTokens, limits.maxTotalTokens - maxOutputTokens);
        if (contextWindow !== undefined) room = Math.min(room, contextWindow - maxOutputTokens);
        const kept = fragments.filter(f => f.trim().length > 0);
        if (room >= 257 && kept.length > 0) prompt = minimizeContext(system, [prompt], kept, room) ?? prompt;
      }
      const bytes = new TextEncoder().encode(system).length + new TextEncoder().encode(prompt).length;
      if (bytes > MAX_INPUT_BYTES) return fail('invalid_input');
      // Conservative byte-based allowance plus message overhead, not a provider tokenizer.
      // Actual usage beyond this reservation is settled and fails closed.
      const maxInputTokens = conservativeInputTokens(system,prompt);
      if (limits && maxInputTokens > limits.maxInputTokens) return fail('invalid_input');
      // An explicitly configured model window is a separate per-attempt bound.
      // No silent truncation of required context and no reservation or transport on refusal.
      if(contextWindow!==undefined){
        try{if(planContextBudget(maxInputTokens,maxOutputTokens,contextWindow).compactionRequired)return fail('invalid_input');}
        catch{return fail('invalid_input');}
      }
      const circuitKey = circuitId(companyId);
      let releaseProbe: (() => void) | undefined;
      if (circuit) {
        if (!circuit.allows(circuitKey)) return fail('unavailable');
        const inFlight = probing.get(circuit) ?? new Set<string>();
        probing.set(circuit, inFlight);
        // A cooldown has ended: let a single call through as the probe, refuse the rest until it settles.
        if ((circuit.state(circuitKey)?.openUntilMs ?? 0) > 0) {
          if (inFlight.has(circuitKey)) return fail('unavailable');
          inFlight.add(circuitKey); releaseProbe = () => { inFlight.delete(circuitKey); };
        }
      }
      try {
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        // Charge worst-case input/output per attempt; no retry may bypass the logical call ceiling.
        if (limits && attempt*(maxInputTokens+maxOutputTokens)>limits.maxTotalTokens) return fail('budget_exhausted');
        let reservation: Awaited<ReturnType<ModelBudgetPort['reserve']>>;
        try { reservation = await deps.budget.reserve({ companyId, runId, callId, model, attempt, maxInputTokens, maxOutputTokens }); }
        catch { return fail('budget_unavailable'); }
        if (!reservation) return fail('budget_exhausted');
        if (typeof reservation.settle !== 'function') return fail('budget_unavailable');
        // The reservation committed asynchronously. A stop, membership or paid-plan change
        // during that commit must not permit a subsequent external request. Conservatively
        // retain the reservation on refusal; never manufacture provider-reported usage.
        if (deps.resolveTokenPolicy) {
          let same = false;
          try {
            const live = await deps.resolveTokenPolicy(identity);
            same = validRequestTokenPolicy(live) && !!limits && live.revision===limits.revision && live.maxInputTokens===limits.maxInputTokens && live.maxOutputTokens===limits.maxOutputTokens && live.maxTotalTokens===limits.maxTotalTokens;
          } catch { /* fail closed */ }
          if (!same) {
            try { await reservation.settle({outcome:'unavailable',usage:null}); }
            catch { return fail('budget_unavailable'); }
            return fail('unavailable');
          }
        }
        if (deps.beforeDispatch) {
          let permitted = false;
          try { permitted = (await deps.beforeDispatch(companyId,runId,callId)) === true; } catch { /* fail closed */ }
          if (!permitted) {
            try { await reservation.settle({outcome:'unavailable',usage:null}); }
            catch { return fail('budget_unavailable'); }
            return fail('unavailable');
          }
        }
        let receipt: Receipt = { outcome: 'unavailable', usage: null };
        let result: ModelResult = fail('unavailable');
        let outage = true;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('deadline')); }, timeoutMs); });
          const call = async () => {
            const response = await transport(ENDPOINT, { method: 'POST', redirect: 'error', signal: controller.signal, headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify({ model, store: false, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }], max_completion_tokens: maxOutputTokens, ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}) }) });
            if (response.status === 429) return { outcome: 'rate_limited' as const, body: null, outage: false };
            if (!response.ok) return { outcome: 'unavailable' as const, body: null, outage: response.status >= 500 };
            try { return { outcome: 'success' as const, body: await response.json() as unknown, outage: false }; }
            catch { return { outcome: 'invalid_response' as const, body: null, outage: false }; }
          };
          const reply = await Promise.race([call(), deadline]);
          receipt = { outcome: reply.outcome, usage: null };
          outage = reply.outage;
          if (reply.outcome !== 'success') result = fail(reply.outcome);
          else {
            const body = record(reply.body), usage = usageOf(body?.usage);
            const choice = Array.isArray(body?.choices) && body.choices.length === 1 ? record(body.choices[0]) : null;
            const message = record(choice?.message);
            if (!usage) { receipt = { outcome: 'invalid_response', usage: null }; result = fail('invalid_response'); }
            else if (usage.inputTokens > maxInputTokens || usage.outputTokens > maxOutputTokens) { receipt = { outcome: 'usage_exceeded', usage }; result = fail('usage_exceeded'); }
            else if (choice?.finish_reason !== 'stop' || typeof message?.content !== 'string' || !message.content.trim() || message.refusal || message.tool_calls) { receipt = { outcome: 'incomplete', usage }; result = fail('incomplete'); }
            else { receipt = { outcome: 'success', usage }; result = { ok: true, text: message.content, usage }; }
          }
        } catch { /* Ambiguous failure: keep the reservation charged until reconciled. */ }
        finally { if (timer !== undefined) clearTimeout(timer); }
        // Any answer from the provider, a refusal or a rate limit included, means it is reachable.
        if (circuit) { if (outage) circuit.recordFailure(circuitKey); else circuit.recordSuccess(circuitKey); }
        // Null usage is NOT zero cost. The durable port must retain the reservation when usage is unknown.
        try { await reservation.settle(receipt); } catch { return fail('budget_unavailable'); }
        if (receipt.outcome !== 'rate_limited' || attempt === MAX_ATTEMPTS) return result;
        try { await sleep(250); } catch { return fail('unavailable'); }
      }
      return fail('unavailable');
      } finally { releaseProbe?.(); }
    },
  });
}
