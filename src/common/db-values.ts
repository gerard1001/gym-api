import type { Prisma } from '@prisma/client';

/** Prisma DECIMAL → plain number for JSON (coordinates only; money is always Int). */
export function decimalToNumber(d: Prisma.Decimal | null | undefined): number | null {
  return d == null ? null : d.toNumber();
}

/** "HH:MM" → Date for a Postgres TIME column (Prisma uses 1970-01-01 in UTC). */
export function toDbTime(hhmm: string | null | undefined): Date | null {
  return hhmm ? new Date(`1970-01-01T${hhmm}:00.000Z`) : null;
}

/** Postgres TIME column → "HH:MM". */
export function fromDbTime(d: Date | null | undefined): string | null {
  return d ? d.toISOString().slice(11, 16) : null;
}
