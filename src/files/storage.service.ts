import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { config } from '../common/config';
import { AppError } from '../common/errors';

const MAX_BYTES = 2 * 1024 * 1024;

/** Detect image type from magic bytes — never trust the client's mimetype or filename. */
function sniffImage(buf: Buffer): 'png' | 'jpg' | 'webp' | null {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

export const FILE_NAME_RE = /^[0-9a-f-]{36}\.(png|jpg|webp)$/;

/**
 * Local-disk storage, files namespaced by tenant: `<tenantId>/<uuid>.<ext>`.
 * Swap for S3-compatible storage later behind the same interface.
 */
@Injectable()
export class StorageService {
  private readonly root = resolve(config.uploadDir);

  async saveImage(tenantId: string, file: Express.Multer.File | undefined): Promise<string> {
    if (!file) throw new AppError('NO_FILE', 'Choose an image to upload');
    if (file.size > MAX_BYTES) throw new AppError('FILE_TOO_LARGE', 'Images must be 2 MB or smaller');
    const ext = sniffImage(file.buffer);
    if (!ext) throw new AppError('BAD_FILE_TYPE', 'Upload a PNG, JPEG or WebP image');
    const name = `${randomUUID()}.${ext}`;
    await mkdir(join(this.root, tenantId), { recursive: true });
    await writeFile(join(this.root, tenantId, name), file.buffer);
    return `${tenantId}/${name}`;
  }

  async read(tenantId: string, name: string): Promise<Buffer | null> {
    if (!FILE_NAME_RE.test(name)) return null;
    try {
      return await readFile(join(this.root, tenantId, name));
    } catch {
      return null;
    }
  }

  async remove(path: string | null | undefined) {
    if (!path) return;
    const [tenantId, name] = path.split('/');
    if (!FILE_NAME_RE.test(name ?? '')) return;
    await unlink(join(this.root, tenantId, name)).catch(() => undefined);
  }
}

export const uploadOptions = { limits: { fileSize: MAX_BYTES, files: 1 } };
