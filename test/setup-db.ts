/**
 * Before the test run: create the test database if needed, apply every migration, and empty all
 * tables (the GymPin plans inserted by the migrations are kept). Run with `pnpm test`.
 */
import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { Client } from 'pg';
import { testDatabaseUrl } from './test-db-url';

const KEEP = new Set(['_prisma_migrations', 'saas_plans']);

async function main() {
  const url = new URL(testDatabaseUrl());
  const name = url.pathname.slice(1);
  url.searchParams.delete('schema');
  const admin = new URL(url);
  admin.pathname = '/postgres';
  const a = new Client({ connectionString: admin.toString() });
  await a.connect();
  const exists = await a.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!exists.rowCount) await a.query(`CREATE DATABASE "${name.replace(/"/g, '')}"`);
  await a.end();

  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, DATABASE_URL: testDatabaseUrl(), DIRECT_URL: testDatabaseUrl() } });

  const c = new Client({ connectionString: url.toString() });
  await c.connect();
  const { rows } = await c.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`);
  const tables = rows.map((r) => r.tablename).filter((t) => !KEEP.has(t));
  if (tables.length) await c.query(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
  await c.end();
  console.log(`Test database "${name}" ready (${tables.length} tables emptied)`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
