import type { PrismaClient } from '@prisma/client';

/**
 * A lease so only one server runs a background job at a time. Unlike a session advisory lock it
 * does not depend on which pooled connection runs the query, and it expires on its own if a
 * server dies mid-run. Returns false when another run holds it.
 */
export async function withLease(prisma: PrismaClient, name: string, ttlMinutes: number, fn: () => Promise<void>): Promise<boolean> {
  const key = `lease:${name}`;
  const claimed = await prisma.$executeRaw`
    INSERT INTO platform_settings ("key", "value", "updatedAt") VALUES (${key}, '{}'::jsonb, now())
    ON CONFLICT ("key") DO UPDATE SET "updatedAt" = now()
    WHERE platform_settings."updatedAt" < now() - make_interval(mins => ${ttlMinutes}::int)`;
  if (!claimed) return false;
  try {
    await fn();
  } finally {
    await prisma.$executeRaw`UPDATE platform_settings SET "updatedAt" = now() - interval '1 day' WHERE "key" = ${key}`;
  }
  return true;
}
