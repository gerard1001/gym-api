/**
 * One-time copy of images saved on disk (UPLOAD_DIR) into the S3 bucket, under the same paths.
 * Safe to run again: files already in the bucket are skipped. Nothing on disk is deleted.
 *
 *   pnpm storage:copy-to-s3            # copy
 *   pnpm storage:copy-to-s3 --dry-run  # only list what would be copied
 */
import 'dotenv/config';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { HeadObjectCommand } from '@aws-sdk/client-s3';
import { config } from '../src/common/config';
import { S3FileStore } from '../src/files/file-store';

const FILE = /^[0-9a-f-]{36}\.(png|jpg|webp)$/;
const TENANT = /^[0-9a-f-]{36}$/;
const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

async function main() {
  const dry = process.argv.includes('--dry-run');
  const store = new S3FileStore();
  const root = resolve(config.uploadDir);
  let copied = 0;
  let skipped = 0;
  let failed = 0;
  const tenants = (await readdir(root, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && TENANT.test(d.name));
  for (const t of tenants) {
    for (const name of (await readdir(join(root, t.name))).filter((n) => FILE.test(n))) {
      const key = `${t.name}/${name}`;
      try {
        const exists = await store.client
          .send(new HeadObjectCommand({ Bucket: store.bucket, Key: store.objectKey(key) }))
          .then(() => true)
          .catch((e: { $metadata?: { httpStatusCode?: number } }) => {
            if (e.$metadata?.httpStatusCode === 404) return false;
            throw e;
          });
        if (exists) {
          skipped++;
          continue;
        }
        if (!dry) await store.put(key, await readFile(join(root, t.name, name)), TYPES[name.split('.').pop()!]);
        copied++;
        console.log(`${dry ? 'would copy' : 'copied'} ${key}`);
      } catch (e) {
        failed++;
        console.error(`FAILED ${key}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  console.log(`\n${dry ? 'Would copy' : 'Copied'} ${copied}, already in the bucket ${skipped}, failed ${failed} (bucket ${store.bucket}${config.storage.s3.prefix ? `, prefix ${config.storage.s3.prefix}` : ''}).`);
  if (failed) process.exitCode = 1;
}

void main();
