/** One weekday of a branch's hours (dayOfWeek 0 = Sunday; times "HH:mm" in gym time). */
export type DayHours = { dayOfWeek: number; opensAt: string | null; closesAt: string | null; isClosed: boolean };
export type Closure = { name: string; startsAt: Date; endsAt: Date };
export type OpeningState = { state: 'OPEN' | 'OUTSIDE_HOURS' | 'CLOSED'; message: string | null };

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Local weekday (0 = Sunday) and minutes since midnight at `now` in the timezone. */
function localNow(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { weekday, minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

/**
 * Is the branch open at `now`? Rules:
 * - a closure covering `now` → CLOSED;
 * - no hours set for today → OPEN (gyms without hours are never restricted);
 * - a day marked closed → CLOSED (unless last night's hours run past midnight into now);
 * - a day with hours: open from `opensAt − grace` to `closesAt`; closesAt ≤ opensAt means it
 *   closes after midnight (e.g. 05:00–01:00); a day set without times is open all day.
 */
export function openingState(now: Date, timeZone: string, week: DayHours[], closures: Closure[], graceMinutes: number): OpeningState {
  const closure = closures.find((c) => c.startsAt <= now && now < c.endsAt);
  if (closure) return { state: 'CLOSED', message: `Closed: ${closure.name}` };

  const { weekday, minutes } = localNow(now, timeZone);
  const day = week.find((d) => d.dayOfWeek === weekday);
  const yesterday = week.find((d) => d.dayOfWeek === (weekday + 6) % 7);

  // Last night's hours running past midnight (e.g. Friday 18:00–02:00, now Saturday 01:00).
  if (yesterday && !yesterday.isClosed && yesterday.opensAt && yesterday.closesAt) {
    const yo = toMin(yesterday.opensAt);
    const yc = toMin(yesterday.closesAt);
    if (yc <= yo && minutes < yc) return { state: 'OPEN', message: null };
  }

  if (!day) return { state: 'OPEN', message: null };
  if (day.isClosed) return { state: 'CLOSED', message: 'Closed today' };
  if (!day.opensAt || !day.closesAt) return { state: 'OPEN', message: null };

  const open = toMin(day.opensAt);
  const close = toMin(day.closesAt);
  const overnight = close <= open;
  const from = Math.max(0, open - graceMinutes);
  const inside = overnight ? minutes >= from : minutes >= from && minutes < close;
  if (inside) return { state: 'OPEN', message: null };
  if (minutes < from) return { state: 'OUTSIDE_HOURS', message: `Closed now — opens at ${day.opensAt}` };
  return { state: 'OUTSIDE_HOURS', message: `Closed now — closed at ${day.closesAt}` };
}
