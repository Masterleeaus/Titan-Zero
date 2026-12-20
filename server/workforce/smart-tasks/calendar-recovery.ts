/**
 * One bounded calendar recovery pass for the existing scheduler. No timers,
 * queue or second runner. Each store operation commits independently.
 * The dispatch port MUST pin the expected active head revision/version and
 * canonical due slot in its existing tenant-authorized execution boundary.
 */
import type { CalendarCursor } from './calendar-cursor-store.ts';
import { dueWallClockSlots, type WallClockSlot } from './schedule-slots.ts';
import { durableRunKey, type DurableClaims } from './durable-claims.ts';

/** Bound catch-up per tenant/task/pass; retain pending slots at the durable watermark. */
export const MAX_RECOVERY_SLOTS_PER_PASS = 8;

export interface CalendarRecoveryDeps {
  cursors: {
    current(companyId: string, taskId: string): Promise<CalendarCursor | null>;
    advance(expected: CalendarCursor, through: number): Promise<CalendarCursor | null>;
  };
  claims: Pick<DurableClaims,'get'>;
  dispatch(expected: CalendarCursor, slot: WallClockSlot): Promise<unknown>;
}
export interface CalendarRecoveryResult {
  status: 'inactive' | 'current' | 'advanced' | 'blocked' | 'changed';
  watermark: number | null;
  processed: number;
  reason?: string;
}
function sameActivation(a: CalendarCursor, b: CalendarCursor): boolean {
  return a.companyId === b.companyId && a.taskId === b.taskId && a.version === b.version &&
    a.headRevision === b.headRevision && a.schedule.timezone === b.schedule.timezone &&
    a.schedule.anchorDate === b.schedule.anchorDate && a.schedule.every === b.schedule.every &&
    a.schedule.at === b.schedule.at;
}
export async function recoverCalendarTask(companyId: string, taskId: string, through: number,
  deps: CalendarRecoveryDeps): Promise<CalendarRecoveryResult> {
  if (!Number.isSafeInteger(through) || through < 0) throw new TypeError('Invalid recovery clock');
  let cursor = await deps.cursors.current(companyId,taskId);
  if (!cursor) return {status:'inactive',watermark:null,processed:0};
  if (cursor.companyId !== companyId || cursor.taskId !== taskId) throw new Error('Calendar scope mismatch');
  const original = cursor;
  let processed = 0;
  const finish = (status: CalendarRecoveryResult['status'],reason?: string): CalendarRecoveryResult =>
    ({status,watermark:cursor?.watermark ?? null,processed,...(reason ? {reason} : {})});
  if (through < cursor.watermark) return finish('blocked','clock_before_watermark');
  if (through === cursor.watermark) return finish('current');
  if (through - cursor.watermark > 31*86400000) return finish('blocked','recovery_window_exceeded');
  const slots = dueWallClockSlots(cursor.schedule,cursor.watermark,through);
  for (const slot of slots) {
    // Stop before reading or dispatching another occurrence. Only committed
    // terminal claims advance the cursor; the next pass resumes the backlog.
    if (processed >= MAX_RECOVERY_SLOTS_PER_PASS) return finish('advanced','recovery_batch_limit');
    const latest = await deps.cursors.current(companyId,taskId);
    if (!latest || !sameActivation(original,latest) || latest.revision !== cursor.revision ||
        latest.watermark !== cursor.watermark) return finish('changed','calendar_cursor_changed');
    const key = durableRunKey({companyId,taskId,taskVersion:cursor.version,kind:'schedule',ref:slot.ref});
    let claim = await deps.claims.get(companyId,key);
    if (!claim) {
      // Dispatch errors propagate and leave the watermark unchanged. If
      // another worker wins the claim, the durable state below decides.
      await deps.dispatch(cursor,slot);
      claim = await deps.claims.get(companyId,key);
    }
    if (!claim) return finish('blocked','durable_run_missing');
    if (claim.companyId !== companyId || claim.taskId !== taskId || claim.taskVersion !== cursor.version ||
        claim.key !== key) throw new Error('Calendar run identity mismatch');
    // No replay of an existing ready/executing/uncertain/failed run, and no
    // jumping over it. An operator must reconcile it before advancing.
    if (claim.phase !== 'completed' && claim.phase !== 'cancelled') return finish('blocked','run_' + claim.phase);
    const next = await deps.cursors.advance(cursor,slot.dueAt);
    if (!next || !sameActivation(original,next) || next.revision !== cursor.revision+1 ||
        next.watermark !== slot.dueAt) return finish('changed','calendar_cursor_changed');
    cursor = next;
    processed++;
  }
  if (cursor.watermark < through) {
    // Empty windows (including DST gaps) can be advanced without dispatch.
    const next = await deps.cursors.advance(cursor,through);
    if (!next || !sameActivation(original,next) || next.revision !== cursor.revision+1 ||
        next.watermark !== through) return finish('changed','calendar_cursor_changed');
    cursor = next;
  }
  return finish('advanced');
}
