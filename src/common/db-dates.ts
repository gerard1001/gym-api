import type { CalendarDate } from '../shared';

/** Postgres DATE <-> "YYYY-MM-DD". Prisma represents DATE columns as UTC-midnight Date objects. */
export function toDbDate(date: CalendarDate): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

export function fromDbDate(date: Date): CalendarDate;
export function fromDbDate(date: Date | null | undefined): CalendarDate | null;
export function fromDbDate(date: Date | null | undefined): CalendarDate | null {
  return date ? date.toISOString().slice(0, 10) : null;
}
