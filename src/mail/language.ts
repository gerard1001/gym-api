import type { PrismaClient } from '@prisma/client';
import { isLanguage, type Language } from '../shared';

type Db = Pick<PrismaClient, 'tenant' | 'staffMembership'>;

/** A gym's default language (members and staff without their own get this one). */
export async function tenantLanguage(db: Db, tenantId: string): Promise<Language> {
  const t = await db.tenant.findUnique({ where: { id: tenantId }, select: { defaultLanguage: true } });
  return isLanguage(t?.defaultLanguage) ? t.defaultLanguage : 'en';
}

/**
 * The language to write to a staff member in: their own choice, else the gym's default (the gym
 * the email is about, or else the first gym they work at), else English.
 */
export async function staffLanguage(db: Db, user: { id: string; language?: string | null }, tenantId?: string | null): Promise<Language> {
  if (isLanguage(user.language)) return user.language;
  if (tenantId) return tenantLanguage(db, tenantId);
  const m = await db.staffMembership.findFirst({ where: { userId: user.id, status: 'ACTIVE' }, orderBy: { createdAt: 'asc' }, select: { tenant: { select: { defaultLanguage: true } } } });
  return isLanguage(m?.tenant.defaultLanguage) ? m.tenant.defaultLanguage : 'en';
}
