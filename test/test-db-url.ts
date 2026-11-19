/**
 * The test database: TEST_DATABASE_URL, or DATABASE_URL with "_test" added to the database name.
 * Refuses anything not ending in "_test", so tests can never touch dev or production data.
 */
export function testDatabaseUrl(): string {
  const base = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!base) throw new Error('Set DATABASE_URL (or TEST_DATABASE_URL) in .env');
  const url = new URL(base);
  if (!process.env.TEST_DATABASE_URL) url.pathname = `${url.pathname.replace(/\/$/, '')}_test`;
  const name = url.pathname.slice(1);
  if (!name.endsWith('_test')) throw new Error(`Refusing to run tests against "${name}": the database name must end in _test`);
  return url.toString();
}
