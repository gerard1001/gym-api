import type { DurationUnit } from './enums';

/**
 * Calendar dates (membership start/end) are handled as "YYYY-MM-DD" strings that represent a day
 * in the gym's own timezone. They are stored in Postgres as DATE. Instants (payment time, audit
 * time) are stored as UTC timestamps and only converted to the gym timezone for display.
 */
export type CalendarDate = string;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isCalendarDate(value: string): boolean {
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function toUtc(date: CalendarDate): Date {
  const m = DATE_RE.exec(date);
  if (!m) throw new Error(`Invalid calendar date: ${date}`);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
}

function fromUtc(d: Date): CalendarDate {
  return d.toISOString().slice(0, 10);
}

/** Today's date in the given IANA timezone. */
export function todayInTimezone(timezone: string, now: Date = new Date()): CalendarDate {
  return dateInTimezone(now, timezone);
}

/** The calendar date of an instant in a timezone. */
export function dateInTimezone(instant: Date, timezone: string): CalendarDate {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

export function addDays(date: CalendarDate, days: number): CalendarDate {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return fromUtc(d);
}

/** Add months, clamping to the end of month (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(date: CalendarDate, months: number): CalendarDate {
  const d = toUtc(date);
  const day = d.getUTCDate();
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return fromUtc(target);
}

/**
 * Inclusive end date of a period starting on `start`.
 * A 1-month plan starting 2025-01-10 ends 2025-02-09; a 1-day plan ends the same day.
 */
export function periodEndDate(start: CalendarDate, value: number, unit: DurationUnit): CalendarDate {
  switch (unit) {
    case 'DAY':
      return addDays(start, value - 1);
    case 'WEEK':
      return addDays(start, value * 7 - 1);
    case 'MONTH':
      return monthPeriodEnd(start, value);
    case 'YEAR':
      return monthPeriodEnd(start, value * 12);
  }
}

/**
 * The day before the same day-of-month `months` later. When that day does not exist in the target
 * month (a period starting Jan 31), the period ends on the target month's last day instead of
 * losing days: Jan 31 + 1 month → Feb 28; Jan 10 + 1 month → Feb 9.
 */
function monthPeriodEnd(start: CalendarDate, months: number): CalendarDate {
  const d = toUtc(start);
  const day = d.getUTCDate();
  const lastDayOfTarget = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months + 1, 0)).getUTCDate();
  if (day > lastDayOfTarget) {
    return fromUtc(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, lastDayOfTarget)));
  }
  return addDays(addMonths(start, months), -1);
}

/** b − a in whole days. */
export function diffDays(a: CalendarDate, b: CalendarDate): number {
  return Math.round((toUtc(b).getTime() - toUtc(a).getTime()) / 86_400_000);
}

export function maxDate(a: CalendarDate, b: CalendarDate): CalendarDate {
  return a >= b ? a : b;
}

export function durationLabel(value: number, unit: DurationUnit): string {
  const names: Record<DurationUnit, [string, string]> = {
    DAY: ['day', 'days'],
    WEEK: ['week', 'weeks'],
    MONTH: ['month', 'months'],
    YEAR: ['year', 'years'],
  };
  const [one, many] = names[unit];
  return `${value} ${value === 1 ? one : many}`;
}
