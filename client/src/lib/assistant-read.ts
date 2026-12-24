export const assistantReadPath = "/api/desk/assistant/read";
const nouns = { clients: "customer", work_orders: "job", service_invoices: "overdue invoice", estimates: "quote", unassigned_visits: "unassigned scheduled visit", past_scheduled_visits: "past scheduled visit", completed_unbilled_jobs: "completed unbilled job", open_jobs_no_visit: "scheduled or in-progress job", sent_quotes_past_expiry: "sent quote", expiring_sent_quotes: "sent quote", draft_service_invoices: "draft service invoice" } as const;
type Source = keyof typeof nouns;
export type AssistantOverview = {kind:'overview'; customers:number; jobs:number; overdueInvoices:number; recommendation:'review_overdue'|'none'};
export type AssistantReadResult = AssistantOverview | {kind:'review'; overview:AssistantOverview; text:string} | { kind: "answer"; text: string; source: Source } | { kind: "unsupported" } | {kind:"clarify"; reason:"choose_count"|"unclear_request"} | { kind: "draft"; text: string } | { kind: "reply"; text: string } | { kind: "limit" };
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}
export type DraftContext = { text:string; teamPrefix:string };
const refinementPattern = /^(?:(sales|operations|finance administration) team:\s*)?revise previous draft:\s*(\S.*)$/is;
export function draftContext(question:string, result:AssistantReadResult): DraftContext | null {
  if (result.kind !== 'draft' || !result.text.trim() || result.text.length > 1500) return null;
  const prefix = /^(sales|operations|finance administration) team:/i.exec(question.trim());
  return {text:result.text,teamPrefix:prefix ? prefix[1].toLowerCase()+' team: ' : ''};
}
/** One question and its answer on this screen. Browser memory only: dropped on reset, reload,
 * or any company, user or role change. Never stored or synced. */
export type ConversationTurn = { question: string; result: AssistantReadResult };
export type HistoryTurn = { question: string; answer: string };
export const MAX_SCREEN_TURNS = 6;
const MAX_HISTORY_TURNS = 3, MAX_HISTORY_ANSWER = 1000;
export function addTurn(turns: readonly ConversationTurn[], turn: ConversationTurn): ConversationTurn[] {
  return [...turns, turn].slice(-MAX_SCREEN_TURNS);
}
/** Only earlier general AI answers go back as follow-up context: never verified counts,
 * overviews, reviews or drafts, so no business record reaches the provider this way. */
export function conversationHistory(turns: readonly ConversationTurn[]): HistoryTurn[] {
  const history: HistoryTurn[] = [];
  for (const turn of turns) {
    const question = turn.question.trim();
    if (turn.result.kind !== 'reply' || !question || question.length > 256 || !turn.result.text.trim() || turn.result.text.length > MAX_HISTORY_ANSWER) continue;
    history.push({ question, answer: turn.result.text });
  }
  return history.slice(-MAX_HISTORY_TURNS);
}
export function assistantQuestion(text: string, prior?:DraftContext|null, history: readonly HistoryTurn[] = []): { text: string; previousDraft?:string; history?: HistoryTurn[] } {
  const clean = text.trim();
  if (!clean || clean.length > 256) throw new Error("Enter a question of up to 256 characters.");
  const match = refinementPattern.exec(clean);
  if (match) {
    const prefix = match[1] ? match[1].toLowerCase()+' team: ' : '';
    if (!prior || prior.teamPrefix !== prefix || !prior.text.trim() || prior.text.length > 1500) throw new Error('A matching previous draft is required.');
    return {text:clean,previousDraft:prior.text};
  }
  return history.length ? { text: clean, history: history.slice(-MAX_HISTORY_TURNS).map(turn => ({ question: turn.question, answer: turn.answer })) } : { text: clean };
}
function parseOverview(value: unknown): AssistantOverview | null {
  if (!record(value) || value.kind !== 'overview' || Object.keys(value).length !== 5) return null;
  const {customers,jobs,overdueInvoices} = value;
  if (typeof customers !== 'number' || typeof jobs !== 'number' || typeof overdueInvoices !== 'number' || ![customers,jobs,overdueInvoices].every(n=>Number.isSafeInteger(n)&&n>=0)) return null;
  const recommendation=value.recommendation;
  if ((recommendation!=='review_overdue'&&recommendation!=='none')||(recommendation==='review_overdue'&&overdueInvoices===0)) return null;
  return {kind:'overview',customers,jobs,overdueInvoices,recommendation};
}
export function parseAssistantRead(body: unknown): AssistantReadResult {
  if (!record(body) || !record(body.data)) throw new Error("Assistant response unavailable.");
  const result = body.data;
  const overview = parseOverview(result);
  if (overview) return overview;
  if (result.kind === 'review' && Object.keys(result).length === 3 && typeof result.text === 'string' && result.text.trim() && result.text.length <= 16384) {
    const facts = parseOverview(result.overview);
    if (facts) return {kind:'review',overview:facts,text:result.text};
  }
  if (result.kind === "draft" && Object.keys(result).length === 2 && typeof result.text === "string" && result.text.trim() && result.text.length <= 16384) return { kind: "draft", text: result.text };
  if (result.kind === "reply" && Object.keys(result).length === 2 && typeof result.text === "string" && result.text.trim() && result.text.length <= 16384) return { kind: "reply", text: result.text };
  if (result.kind === "limit" && Object.keys(result).length === 1) return { kind: "limit" };
  if (result.kind === "unsupported" && Object.keys(result).length === 1) return { kind: "unsupported" };
  if (result.kind === "clarify" && (result.reason === "choose_count" || result.reason === "unclear_request") && Object.keys(result).length === 2) return {kind:"clarify",reason:result.reason};
  if (result.kind !== "answer" || typeof result.source !== "string" || !Object.hasOwn(nouns, result.source) ||
      typeof result.count !== "number" || !Number.isSafeInteger(result.count) || result.count < 0 || typeof result.text !== "string") {
    throw new Error("Assistant response unavailable.");
  }
  const source = result.source as Source;
  if (source === "estimates") return { kind: "answer", text: "Your company has " + result.count + " quote" + (result.count === 1 ? "" : "s") + " due for follow-up.", source };
  if (source === "past_scheduled_visits") return { kind: "answer", text: "Your company has " + result.count + " visit" + (result.count === 1 ? "" : "s") + " still scheduled past the recorded end time.", source };
  if (source === "completed_unbilled_jobs") return { kind: "answer", text: "Your company has " + result.count + " completed job" + (result.count === 1 ? "" : "s") + " without a service invoice after the 60-minute review grace.", source };
  if (source === "open_jobs_no_visit") return { kind: "answer", text: "Your company has " + result.count + " scheduled or in-progress job" + (result.count === 1 ? "" : "s") + " without an active or not-yet-ended scheduled visit.", source };
  if (source === "sent_quotes_past_expiry") return { kind: "answer", text: "Your company has " + result.count + " sent quote" + (result.count === 1 ? "" : "s") + " past the recorded expiry.", source };
  if (source === "expiring_sent_quotes") return { kind: "answer", text: "Your company has " + result.count + " sent quote" + (result.count === 1 ? "" : "s") + " due to expire in the next seven days.", source };
  if (source === "draft_service_invoices") return { kind: "answer", text: "Your company has " + result.count + " draft service invoice" + (result.count === 1 ? "" : "s") + ".", source };
  const noun = nouns[source];
  return { kind: "answer", text: "Your company has " + result.count + " " + noun + (result.count === 1 ? "." : "s."), source };
}

/** Jason, 18 Dec 2026: every AI output carries this notice. Same wording as the earned-autonomy
 * CONDITIONAL_AI_NOTICE proposed in #1101; use one shared constant once that lands. */
export const AI_OUTPUT_NOTICE = 'This AI-generated output is subject to site viewing or staff confirmation.';

/** The text a "Copy draft" button puts on the clipboard: the draft followed by the notice, so a
 * draft pasted into an email or message keeps it (owner direction on #474, 19 Dec 2026). */
export function copyableDraft(text: string): string {
  const draft = text.trim();
  return draft.endsWith(AI_OUTPUT_NOTICE) ? draft : draft + "\n\n" + AI_OUTPUT_NOTICE;
}
