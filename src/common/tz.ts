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

/**
 * Formats an instant as ISO 8601 in the given timezone, with its offset:
 * 2026-12-24T22:00:00Z in Africa/Kigali → "2026-12-25T00:00:00+02:00".
 * Same moment as the UTC form (any ISO parser reads it correctly), but shows the gym's local
 * wall-clock time — used for things people think of locally, like branch closures.
 */
export function toZonedIso(instant: Date, timeZone: string): string {
  const ms = instant.getTime();
  const offsetMin = Math.round(tzOffset(ms, timeZone) / 60_000);
  const local = new Date(ms + offsetMin * 60_000).toISOString().slice(0, 19);
  const sign = offsetMin < 0 ? '-' : '+';
  const abs = Math.abs(offsetMin);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${local}${sign}${hh}:${mm}`;
}

/** The UTC instant of a wall-clock time ("HH:mm") on a calendar day in the given timezone. */
export function zonedDateTime(date: CalendarDate, time: string, timeZone: string): Date {
  const guess = Date.parse(`${date}T${time}:00Z`);
  let result = guess - tzOffset(guess, timeZone);
  result = guess - tzOffset(result, timeZone);
  return new Date(result);
}
