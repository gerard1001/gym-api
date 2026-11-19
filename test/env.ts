/** Imported first by every test file: point the app at the test database, with no outside services. */
import 'dotenv/config';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testDatabaseUrl } from './test-db-url';

process.env.DATABASE_URL = testDatabaseUrl();
process.env.DIRECT_URL = testDatabaseUrl(); // never migrate the real database from a test
process.env.NODE_ENV = 'test';
process.env.DISABLE_RATE_LIMIT = 'true';
process.env.REMINDERS_ENABLED = 'false';
process.env.SAAS_BILLING_ENABLED = 'false';
// No real messages or emails, ever.
process.env.TWILIO_ACCOUNT_SID = '';
process.env.TWILIO_AUTH_TOKEN = '';
process.env.MAILJET_API_KEY = '';
process.env.MAILJET_API_SECRET = '';
process.env.PUSH_PROVIDER = 'log';
process.env.UPLOAD_DIR = mkdtempSync(join(tmpdir(), 'gympin-test-uploads-'));
process.env.STORAGE_DRIVER = 'local'; // never the real bucket
process.env.WEB_ORIGIN = 'http://localhost:3100';
