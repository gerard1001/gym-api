import { DeleteObjectCommand, GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { config } from '../common/config';

/** Where file bytes live. Keys are `<tenantId>/<uuid>.<ext>` (checked by the caller). */
export interface FileStore {
  readonly name: 'local' | 's3';
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** null when there is no such file. */
  get(key: string): Promise<Buffer | null>;
  /** Never throws for a missing file. */
  delete(key: string): Promise<void>;
}

/** Files under UPLOAD_DIR on this machine (development, tests). */
export class LocalFileStore implements FileStore {
  readonly name = 'local' as const;
  private readonly root = resolve(config.uploadDir);

  async put(key: string, body: Buffer) {
    const [tenantId, name] = key.split('/');
    await mkdir(join(this.root, tenantId), { recursive: true });
    await writeFile(join(this.root, tenantId, name), body);
  }

  async get(key: string) {
    const [tenantId, name] = key.split('/');
    try {
      return await readFile(join(this.root, tenantId, name));
    } catch {
      return null;
    }
  }

  async delete(key: string) {
    const [tenantId, name] = key.split('/');
    await unlink(join(this.root, tenantId, name)).catch(() => undefined);
  }
}

/** A private S3 bucket (objects are never public: the API serves them after its own checks). */
export class S3FileStore implements FileStore {
  readonly name = 's3' as const;
  readonly client: S3Client;

  readonly bucket: string;
  private readonly prefix: string;

  constructor(opts: { bucket?: string; prefix?: string; region?: string; endpoint?: string; credentials?: { accessKeyId: string; secretAccessKey: string } } = {}) {
    const o = { ...config.storage.s3, ...opts };
    if (!o.bucket) throw new Error('STORAGE_DRIVER=s3 needs S3_BUCKET');
    this.bucket = o.bucket;
    this.prefix = o.prefix ?? '';
    this.client = new S3Client({
      region: o.region || undefined,
      ...(o.endpoint ? { endpoint: o.endpoint, forcePathStyle: true } : {}),
      ...(opts.credentials ? { credentials: opts.credentials } : {}),
    });
  }

  objectKey(key: string) {
    return `${this.prefix}${key}`;
  }

  async put(key: string, body: Buffer, contentType: string) {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.objectKey(key),
        Body: body,
        ContentType: contentType,
        // File names are random and never reused, so a copy can be cached for long.
        CacheControl: 'private, max-age=31536000, immutable',
        ServerSideEncryption: 'AES256',
      }),
    );
  }

  async get(key: string) {
    try {
      const r = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key) }));
      return r.Body ? Buffer.from(await r.Body.transformToByteArray()) : null;
    } catch (e) {
      if (e instanceof NoSuchKey || (e instanceof S3ServiceException && e.$metadata.httpStatusCode === 404)) return null;
      throw e;
    }
  }

  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key) }));
  }
}

export function makeFileStore(): FileStore {
  return config.storage.driver === 's3' ? new S3FileStore() : new LocalFileStore();
}
