/**
 * Visit times of a repeating booking (#706, booking side). Each visit keeps the first visit's local wall-clock time in
 * the calendar's timezone, so a weekly 9:00 clean stays at 9:00 across a daylight-saving change. A visit whose local
 * time does not exist that day, or happens twice, is reported rather than guessed (DECISIONS RS3).
 */
import { wallPartsOf } from "./availability.ts";
import { resolveLocalTime } from "./local-time.ts";

const DAY_MS = 86_400_000;

export type SeriesVisitTime =
  | { ok: true; startsAt: Date; endsAt: Date }
  | { ok: false; local: string; reason: "nonexistent" | "ambiguous" };

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** The start and end of every visit, first visit included, in order. The length of each visit stays the same. */
export function seriesVisitTimes(
  firstStart: Date,
  firstEnd: Date,
  timezone: string,
  stepDays: number,
  count: number,
): SeriesVisitTime[] {
  const lengthMs = firstEnd.getTime() - firstStart.getTime();
  const wall = wallPartsOf(firstStart, timezone);
  // Seconds and milliseconds past the minute carry over unchanged, so a 09:00:30 start stays 09:00:30.
  const subMinuteMs = (wall.second * 1000) + (firstStart.getTime() % 1000 + 1000) % 1000;
  const firstDay = Date.UTC(wall.year, wall.month - 1, wall.day);
  const visits: SeriesVisitTime[] = [];
  for (let i = 0; i < count; i += 1) {
    const day = new Date(firstDay + i * stepDays * DAY_MS);
    const [y, mo, d] = [day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate()];
    const local = `${y}-${pad(mo)}-${pad(d)}T${pad(wall.hour)}:${pad(wall.minute)}`;
    const resolved = i === 0 ? { kind: "exact" as const, instant: firstStart } : resolveLocalTime(y, mo, d, wall.hour, wall.minute, timezone);
    if (resolved.kind === "nonexistent") visits.push({ ok: false, local, reason: "nonexistent" });
    else if (resolved.kind === "ambiguous") visits.push({ ok: false, local, reason: "ambiguous" });
    else {
      const startsAt = i === 0 ? firstStart : new Date(resolved.instant.getTime() + subMinuteMs);
      visits.push({ ok: true, startsAt, endsAt: new Date(startsAt.getTime() + lengthMs) });
    }
  }
  return visits;
}
