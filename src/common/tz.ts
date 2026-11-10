import type { CalendarDate } from '../shared';

/** Offset (ms) of a timezone from UTC at a given instant. */
function tzOffset(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/** The UTC instant at which a calendar day starts in the given timezone. */
export function zonedDayStart(date: CalendarDate, timeZone: string): Date {
  const guess = Date.parse(`${date}T00:00:00Z`);
  let result = guess - tzOffset(guess, timeZone);
  // Re-evaluate once in case the offset differs at the result (DST transitions).
  result = guess - tzOffset(result, timeZone);
  return new Date(result);
}
