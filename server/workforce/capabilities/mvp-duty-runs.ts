/**
 * One deterministic duty per MVP Agent Team, run end to end through the shared runtime (issue #489,
 * Workforce-Source BLUEPRINT step 4): trigger, fixed canonical reads, bounded drafts, receipt.
 *
 *  - Sales, quiet-quote-follow-up: quotes sent at least three days ago that are still open get one
 *    follow-up draft each. The draft restates only what is on the quote.
 *  - Operations, morning-schedule-brief: the day's open visits that have nobody assigned, are assigned to
 *    someone who is not active staff, or belong to a cancelled job. A brief only: nothing is written.
 *  - Finance Administration, overdue-reminders: the oldest overdue invoice with a balance gets one reminder draft.
 *    Finance Administration changes ask first (team-permissions.ts, owner decision 16 December 2026), so the run
 *    waits for an owner or admin approval before the draft is staged, and stages one reminder per run.
 *
 * Nothing here calls a model, sends a message or moves money. Customer messages are staged drafts for a
 * person to review; customer_messages.send is never part of a duty run. Read plans are fixed: the caller
 * picks a duty and, for the brief, a date, never a tool, filter or record.
 *
 * Pure module: no database, network or environment access. compose.ts runs the plan (runTeamDuty).
 */
import { checkDraftFacts, type RulePack } from '../runtime/draft-checks.ts';
import type { RosterAgent } from '../roster.ts';
import { MVP_TEAM_DUTIES } from './mvp-teams.ts';

export const DUTY_DRAFT_TOOL = 'customer_messages.draft';
/** Most drafts any duty run stages. The rest wait for the next run, and the receipt says the run was cut. */
export const MAX_DUTY_DRAFTS = 10;
/** Most brief items one run returns. */
export const MAX_DUTY_FINDINGS = 20;
/** A sent quote is quiet once this many days pass with no answer. */
export const QUIET_QUOTE_DAYS = 3;
const READ_LIMIT = 50;

export const TEAM_LEADS = {
  sales: 'sales-team-lead',
  operations: 'operations-team-lead',
  'finance-admin': 'finance-admin-team-lead',
} as const;
type DutyTeam = keyof typeof TEAM_LEADS;

export const TEAM_DUTY_RUNS = {
  'quiet-quote-follow-up': { team: 'sales', role: 'quote-follow-up', name: 'Quiet quote follow-up', drafts: true, maxDrafts: MAX_DUTY_DRAFTS },
  'morning-schedule-brief': { team: 'operations', role: 'field-daily-schedule-brief', name: 'Morning schedule brief', drafts: false, maxDrafts: 0 },
  'overdue-reminders': { team: 'finance-admin', role: 'payment-reminder', name: 'Overdue invoice reminders', drafts: true, maxDrafts: 1 },
} as const satisfies Record<string, { team: DutyTeam; role: string; name: string; drafts: boolean; maxDrafts: number }>;
export type TeamDutyId = keyof typeof TEAM_DUTY_RUNS;

export function isTeamDuty(value: unknown): value is TeamDutyId {
  return typeof value === 'string' && Object.hasOwn(TEAM_DUTY_RUNS, value);
}

/** The duty's tools, exactly as the MVP pack lists them. A drift between the two disables the duty. */
export function dutyTools(id: TeamDutyId): readonly string[] | null {
  const def = TEAM_DUTY_RUNS[id];
  const duty = MVP_TEAM_DUTIES.find((d) => d.dutyId === id && d.team === def.team && d.roleId === def.role);
  if (!duty) return null;
  const hasDraft = duty.tools.includes(DUTY_DRAFT_TOOL);
  if (hasDraft !== def.drafts || duty.tools.some((t) => t.endsWith('.send'))) return null;
  return duty.tools;
}

export interface DutyRead { tool: string; params: Record<string, unknown> }
export interface DutyInput { date?: unknown }

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
function validDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = DATE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** The fixed reads for a duty. Null when the input is not exactly what the duty takes. */
export function dutyReads(id: TeamDutyId, input: DutyInput = {}): readonly DutyRead[] | null {
  if (input === null || typeof input !== 'object') return null;
  const keys = Object.keys(input);
  if (id === 'morning-schedule-brief') {
    if (keys.length !== 1 || keys[0] !== 'date' || !validDate(input.date)) return null;
    return [
      { tool: 'project_visits.list', params: { fromDate: input.date, toDate: input.date, limit: READ_LIMIT } },
      { tool: 'work_orders.list', params: { status: 'cancelled', limit: READ_LIMIT } },
      { tool: 'users.list', params: { limit: READ_LIMIT } },
    ];
  }
  if (keys.length !== 0) return null;
  if (id === 'quiet-quote-follow-up') return [{ tool: 'estimates.list', params: { status: 'sent', limit: READ_LIMIT } }];
  return [{ tool: 'invoices.list', params: { status: 'overdue', limit: READ_LIMIT } }];
}

export interface DutyAssignment { agentId: string; leadId: string; autonomy: 'suggest' | 'auto' | 'predictive' }

/**
 * The team members who may run a duty: exactly one active team lead and exactly one active specialist in the
 * duty's role, the specialist allowed every duty tool. A duty that stages drafts needs the specialist on auto,
 * because suggest cannot write and predictive only stages shadow changes.
 */
export function dutyAgent(companyId: string, rows: readonly RosterAgent[], id: TeamDutyId): DutyAssignment | null {
  if (!isTeamDuty(id)) return null;
  const def = TEAM_DUTY_RUNS[id];
  const tools = dutyTools(id);
  if (!tools) return null;
  const inTeam = rows.filter((a) => a.companyId === companyId && (a.teamId === def.team || a.teamId === 'team-' + def.team));
  const leads = inTeam.filter((a) => a.roleId === TEAM_LEADS[def.team]);
  const specialists = inTeam.filter((a) => a.roleId === def.role);
  if (leads.length !== 1 || specialists.length !== 1 || leads[0].status !== 'active' || specialists[0].status !== 'active') return null;
  const specialist = specialists[0];
  const autonomy = specialist.autonomy;
  if (autonomy !== 'suggest' && autonomy !== 'auto' && autonomy !== 'predictive') return null;
  if (def.drafts && autonomy !== 'auto') return null;
  if (!tools.every((t) => specialist.permissions.includes(t))) return null;
  return { agentId: specialist.agentId, leadId: leads[0].agentId, autonomy };
}

export interface DutyDraft { sourceId: string; clientId: string; channel: 'email'; subject: string; body: string }

/**
 * Owner decision, 18 December 2026: every output carries a note that it is subject to a site viewing or staff
 * confirmation. Each customer message a team drafts ends its text with the note for its kind.
 */
export const QUOTE_SITE_VIEWING_NOTE = 'This quote is subject to a site viewing or staff confirmation.';
export const REMINDER_CONFIRMATION_NOTE = 'This reminder is subject to staff confirmation.';
export const QUOTE_FOLLOW_UP_SUBJECT = 'Following up on your quote';
export const INVOICE_REMINDER_SUBJECT = 'Invoice reminder';
export type DutyFindingKind = 'unassigned' | 'off_roster' | 'job_cancelled';
export interface DutyFinding { visitId: string; projectId: string | null; scheduledStart: string | null; kinds: DutyFindingKind[] }
export interface DutyOutcome { drafts: DutyDraft[]; findings: DutyFinding[]; truncated: boolean }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

type Rows = { rows: Record<string, unknown>[]; truncated: boolean };
function listOf(output: unknown): Rows | null {
  if (output === null || typeof output !== 'object') return null;
  const o = output as Record<string, unknown>;
  if (!Array.isArray(o.rows) || typeof o.truncated !== 'boolean') return null;
  // A partial or ambiguous read is not authoritative: dropping malformed staff rows
  // can falsely mark a visit off-roster, and duplicate records can repeat drafts.
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const row of o.rows) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) return null;
    const record = row as Record<string, unknown>;
    const id = str(record.id);
    if (id === null || seen.has(id)) return null;
    seen.add(id);
    rows.push(record);
  }
  return { rows, truncated: o.truncated };
}
function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}
function time(value: unknown): number | null {
  const s = str(value);
  if (s === null) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}
function day(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
function money(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * A team does not draft for the same quote or invoice again within this many days of asking about it, whether the
 * draft was staged, is waiting for approval or was turned down. Changed wording (for example a new balance after a part
 * payment) is a new draft.
 */
export const REPEAT_DRAFT_DAYS = 7;

/** The exact tool input for a draft. Staging and the repeat check both use it, so they hash the same params. */
export function dutyDraftParams(draft: DutyDraft): { clientId: string; channel: 'email'; subject: string; body: string } {
  return { clientId: draft.clientId, channel: draft.channel, subject: draft.subject, body: draft.body };
}

/** Drops drafts the caller marks as repeats, then applies the cap, so a repeat never takes the place of a new item. */
function capped(all: DutyDraft[], cap: number, skip: ((draft: DutyDraft) => boolean) | undefined): { drafts: DutyDraft[]; more: boolean } {
  const fresh = skip === undefined ? all : all.filter((d) => !skip(d));
  return { drafts: fresh.slice(0, cap), more: fresh.length > cap };
}

/**
 * The facts a team draft rests on, checked with the ported draft checks (runtime/draft-checks.ts) before anything is
 * drafted: amounts may not be negative, a quote's expiry may not come before it was sent, an invoice may not fall due
 * before it was issued. A record that fails a hard check is left out rather than written up for a customer.
 */
export const DUTY_FACT_RULES: RulePack = Object.freeze({
  key: 'team_duty.v1',
  version: '1.0.0',
  rules: {
    contextNumericThresholds: { quote_amount: { min: 0 }, invoice_amount: { min: 0 }, outstanding_amount: { min: 0 } },
    contextDateOrderings: [
      { start: 'quote_sent_at', end: 'quote_expires_at' },
      { start: 'invoice_issued_at', end: 'invoice_due_at' },
    ],
  },
}) as RulePack;

function factsHold(context: Record<string, unknown>): boolean {
  return checkDraftFacts(context, DUTY_FACT_RULES).status === 'passed';
}

function quoteDrafts(list: Rows, now: number, cap: number, skip?: (draft: DutyDraft) => boolean): DutyOutcome {
  const quiet = list.rows.filter((q) => {
    const sent = time(q.sentAt);
    const expires = q.expiresAt === null || q.expiresAt === undefined ? null : time(q.expiresAt);
    return q.status === 'sent' && str(q.id) !== null && typeof q.clientId === 'string' && UUID.test(q.clientId) &&
      sent !== null && sent <= now - QUIET_QUOTE_DAYS * 86_400_000 &&
      (q.expiresAt === null || q.expiresAt === undefined || (expires !== null && expires > now)) &&
      Number.isSafeInteger(q.totalCents) && (q.totalCents as number) > 0 &&
      factsHold({ quote_amount: (q.totalCents as number) / 100, quote_sent_at: q.sentAt, quote_expires_at: q.expiresAt ?? null });
  });
  // Oldest first: the quote that has waited longest is followed up first.
  quiet.sort((a, b) => (time(a.sentAt) as number) - (time(b.sentAt) as number) || String(a.id).localeCompare(String(b.id)));
  const all = quiet.map((q) => {
    const expires = time(q.expiresAt);
    const body = [
      'Hi,',
      '',
      `I'm following up on the quote we sent you on ${day(time(q.sentAt) as number)} for ${money(q.totalCents as number)}.`,
      expires !== null ? `It's valid until ${day(expires)}.` : null,
      'If you have any questions about it, just reply to this message.',
      QUOTE_SITE_VIEWING_NOTE,
    ].filter((line): line is string => line !== null).join('\n');
    return { sourceId: q.id as string, clientId: q.clientId as string, channel: 'email' as const, subject: QUOTE_FOLLOW_UP_SUBJECT, body };
  });
  const { drafts, more } = capped(all, cap, skip);
  return { drafts, findings: [], truncated: list.truncated || more };
}

function amount(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{1,12}(\.\d{1,2})?$/.test(value)) return null;
  return Math.round(Number(value) * 100);
}

/** The ported checks, plus one the pack cannot say: what is still owed may not be more than the invoice total. */
function invoiceFactsHold(i: Record<string, unknown>, balanceCents: number): boolean {
  const totalCents = i.total === undefined || i.total === null ? null : amount(i.total);
  if (i.total !== undefined && i.total !== null && totalCents === null) return false;
  if (totalCents !== null && balanceCents > totalCents) return false;
  return factsHold({
    invoice_amount: totalCents === null ? null : totalCents / 100,
    outstanding_amount: balanceCents / 100,
    invoice_issued_at: i.issuedAt ?? null,
    invoice_due_at: i.dueAt ?? null,
  });
}

function invoiceDrafts(list: Rows, now: number, cap: number, skip?: (draft: DutyDraft) => boolean): DutyOutcome {
  const overdue = list.rows.filter((i) => {
    const balance = amount(i.outstanding);
    const due = time(i.dueAt);
    // Canonical reads return the stored label, even when sent/partial invoices are past due.
    return (i.status === 'sent' || i.status === 'partial' || i.status === 'overdue') && str(i.id) !== null && typeof i.clientId === 'string' && UUID.test(i.clientId) &&
      balance !== null && balance > 0 && due !== null && due < now && invoiceFactsHold(i, balance);
  });
  overdue.sort((a, b) => (time(a.dueAt) as number) - (time(b.dueAt) as number) || String(a.id).localeCompare(String(b.id)));
  const all = overdue.map((i) => {
    const number = str(i.invoiceNumber);
    const currency = str(i.currency);
    const balance = money(amount(i.outstanding) as number) + (currency && currency !== 'AUD' ? ` ${currency}` : '');
    const body = [
      'Hi,',
      '',
      `This is a reminder that invoice ${number ?? ''}`.trimEnd() + ` was due on ${day(time(i.dueAt) as number)} and ${balance} is still outstanding.`,
      'If you have already paid, please ignore this message. If you have any questions, just reply to this message.',
      REMINDER_CONFIRMATION_NOTE,
    ].join('\n');
    return { sourceId: i.id as string, clientId: i.clientId as string, channel: 'email' as const, subject: INVOICE_REMINDER_SUBJECT, body };
  });
  const { drafts, more } = capped(all, cap, skip);
  return { drafts, findings: [], truncated: list.truncated || more };
}

const OPEN_VISIT = new Set(['scheduled', 'arrived', 'in_progress']);

function scheduleBrief(visits: Rows, cancelledJobs: Rows, staff: Rows): DutyOutcome | null {
  // A cut staff list could make an active person look off roster, so the brief refuses rather than guess.
  if (staff.truncated) return null;
  const active = new Set(staff.rows.filter((u) => u.isActive === true).map((u) => str(u.id)).filter((id): id is string => id !== null));
  const cancelled = new Set(cancelledJobs.rows.filter((w) => w.status === 'cancelled').map((w) => str(w.id)).filter((id): id is string => id !== null));
  const findings: DutyFinding[] = [];
  for (const v of visits.rows) {
    const visitId = str(v.id);
    if (visitId === null || typeof v.status !== 'string' || !OPEN_VISIT.has(v.status)) continue;
    const kinds: DutyFindingKind[] = [];
    const assigned = str(v.assignedUserId);
    if (assigned === null) kinds.push('unassigned');
    else if (!active.has(assigned)) kinds.push('off_roster');
    const projectId = str(v.projectId);
    if (projectId !== null && cancelled.has(projectId)) kinds.push('job_cancelled');
    if (kinds.length > 0) findings.push({ visitId, projectId, scheduledStart: str(v.scheduledStart), kinds });
  }
  return {
    drafts: [],
    findings: findings.slice(0, MAX_DUTY_FINDINGS),
    truncated: visits.truncated || cancelledJobs.truncated || findings.length > MAX_DUTY_FINDINGS,
  };
}

/** Turns the fixed reads' outputs into drafts or brief items. Null when an output is not the expected shape. */
/** skip marks drafts that repeat a recent ask (see REPEAT_DRAFT_DAYS); they are left out before the cap is applied. */
export function dutyOutcome(id: TeamDutyId, outputs: readonly unknown[], now: Date, skip?: (draft: DutyDraft) => boolean): DutyOutcome | null {
  if (!isTeamDuty(id) || !Array.isArray(outputs) || !(now instanceof Date) || !Number.isFinite(now.getTime())) return null;
  const lists = outputs.map(listOf);
  if (lists.some((l) => l === null)) return null;
  const [first, second, third] = lists as Rows[];
  const cap = TEAM_DUTY_RUNS[id].maxDrafts;
  if (id === 'quiet-quote-follow-up') return lists.length === 1 ? quoteDrafts(first, now.getTime(), cap, skip) : null;
  if (id === 'overdue-reminders') return lists.length === 1 ? invoiceDrafts(first, now.getTime(), cap, skip) : null;
  return lists.length === 3 ? scheduleBrief(first, second, third) : null;
}

/**
 * What a finished run did, as counts: items found (drafts staged, or brief items) and drafts staged. truncated says
 * the run saw more than it handled; a run finished after an approval reports what it staged and cannot know that.
 */
export interface DutyReceipt { duty: TeamDutyId; items: number; drafts: number; truncated: boolean }

/** Counts only: no customer, record or message text goes into the run's reason. */
export function encodeDutyReceipt(r: DutyReceipt): string {
  return ['team_duty', r.duty, r.items, r.drafts, r.truncated ? 'more' : 'complete'].join(':');
}

export function decodeDutyReceipt(reason: unknown): DutyReceipt | null {
  if (typeof reason !== 'string') return null;
  const m = /^team_duty:([a-z-]+):(0|[1-9]\d?):(0|[1-9]\d?):(more|complete)$/.exec(reason);
  if (!m || !isTeamDuty(m[1])) return null;
  const def = TEAM_DUTY_RUNS[m[1]];
  const items = Number(m[2]);
  const drafts = Number(m[3]);
  if (drafts > def.maxDrafts || items > (def.drafts ? def.maxDrafts : MAX_DUTY_FINDINGS) || (def.drafts && items !== drafts)) return null;
  return { duty: m[1], items, drafts, truncated: m[4] === 'more' };
}

/** The duty a stored run was created for, from its team, or null for any other run. */
export function dutyOfRun(team: { id: string; coordinator: string; members: readonly string[] }): TeamDutyId | null {
  for (const id of Object.keys(TEAM_DUTY_RUNS) as TeamDutyId[]) {
    const def = TEAM_DUTY_RUNS[id];
    if (team.id === def.team && team.coordinator === def.role && team.members.length === 1 && team.members[0] === def.role) return id;
  }
  return null;
}
