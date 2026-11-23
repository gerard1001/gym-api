import { addDays, todayInTimezone, type CalendarDate } from '../shared';
import { zonedDateTime, zonedDayStart } from '../common/tz';
import type { Closure, DayHours } from '../attendance/opening-hours';

/** Open right now, and when it closes / next opens (for visitors, so no check-in grace). */
export interface OpenStatus {
  /** null = the branch has no opening hours set (unknown). */
  openNow: boolean | null;
  /** Gym time "HH:mm" it closes (when open); null when open round the clock. */
  closesAt: string | null;
  /** Gym time "HH:mm" it next opens (when closed); null when unknown or not in the next week. */
  opensAt: string | null;
  opensOn: 'today' | 'tomorrow' | number | null;
}

const UNKNOWN: OpenStatus = { openNow: null, closesAt: null, opensAt: null, opensOn: null };
const DAY_MS = 86_400_000;

const weekdayOf = (d: CalendarDate) => new Date(`${d}T12:00:00Z`).getUTCDay();
const hhmm = (at: Date, timeZone: string) => new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);

/**
 * From a branch's week and closures. Unlike the door rules (which never block a gym without
 * hours), a visitor is told only what the gym set: no hours at all → unknown; a weekday left out →
 * closed that day; a day set without times → open all day; closesAt ≤ opensAt → closes after midnight.
 */
export function openStatus(now: Date, timeZone: string, week: DayHours[], closures: Closure[]): OpenStatus {
  if (!week.length) return UNKNOWN;
  const today = todayInTimezone(timeZone, now);
  // Open stretches from yesterday (overnight hours) to a week ahead, as instants.
  let spans: [number, number][] = [];
  for (let i = -1; i <= 8; i++) {
    const date = addDays(today, i);
    const day = week.find((d) => d.dayOfWeek === weekdayOf(date));
    if (!day || day.isClosed) continue;
    if (!day.opensAt || !day.closesAt) {
      spans.push([zonedDayStart(date, timeZone).getTime(), zonedDayStart(addDays(date, 1), timeZone).getTime()]);
      continue;
    }
    const from = zonedDateTime(date, day.opensAt, timeZone).getTime();
    const overnight = day.closesAt <= day.opensAt;
    const to = zonedDateTime(overnight ? addDays(date, 1) : date, day.closesAt, timeZone).getTime();
    spans.push([from, to]);
  }
  // Closures cut the stretches.
  for (const c of closures) {
    const cs = c.startsAt.getTime();
    const ce = c.endsAt.getTime();
    spans = spans.flatMap(([a, b]): [number, number][] =>
      ce <= a || cs >= b ? [[a, b]] : ([cs > a ? [a, cs] : null, ce < b ? [ce, b] : null].filter(Boolean) as [number, number][]),
    );
  }
  // Touching stretches are one (open all day Monday and Tuesday = open until Tuesday's end).
  spans.sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push([...s]);
  }
  const t = now.getTime();
  const current = merged.find(([a, b]) => a <= t && t < b);
  if (current) {
    // Open for more than a week straight: round the clock.
    const closesAt = current[1] - t > 7 * DAY_MS ? null : hhmm(new Date(current[1]), timeZone);
    return { openNow: true, closesAt, opensAt: null, opensOn: null };
  }
  const next = merged.find(([a]) => a > t && a - t <= 7 * DAY_MS);
  if (!next) return { openNow: false, closesAt: null, opensAt: null, opensOn: null };
  const at = new Date(next[0]);
  const date = todayInTimezone(timeZone, at);
  const opensOn = date === today ? 'today' : date === addDays(today, 1) ? 'tomorrow' : weekdayOf(date);
  return { openNow: false, closesAt: null, opensAt: hhmm(at, timeZone), opensOn };
}
