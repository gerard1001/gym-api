import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

/**
 * Prisma 7 connects through a driver adapter (node-postgres) instead of the Rust query engine.
 * The connection string comes from DATABASE_URL; `?schema=` is honoured by passing it to the adapter.
 */
export function createPrismaClient(): PrismaClient {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set (copy .env.example to .env)');
  const schema = new URL(url).searchParams.get('schema') ?? undefined;
  // Pin every connection to UTC. The adapter reads/writes timestamps assuming a UTC session; the
  // Postgres server here defaults to Africa/Kigali, which otherwise shifts every instant by 2 hours.
  // Connections this server may hold at once (node-postgres default 10). Supabase's session pooler
  // allows ~15 per project in total, shared by every server: keep the sum of all servers under it.
  const max = Number(process.env.DATABASE_POOL_MAX ?? 10);
  const adapter = new PrismaPg({ connectionString: url, options: '-c TimeZone=UTC', max }, { schema });
  return new PrismaClient({ adapter });
}
