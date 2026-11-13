import { Injectable } from '@nestjs/common';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { config } from '../common/config';
import { AppError } from '../common/errors';

/** Upload limit: phone photos are often 3–6 MB; they are shrunk before saving. */
const MAX_BYTES = 10 * 1024 * 1024;
/** Refuse "decompression bombs" (a tiny file that expands to a huge image). */
const MAX_PIXELS = 50_000_000;

/** What the image is for: decides its largest side once saved. */
export type ImageKind = 'logo' | 'avatar' | 'cover' | 'photo' | 'document';
const MAX_SIDE: Record<ImageKind, number> = { logo: 512, avatar: 640, cover: 2000, photo: 1600, document: 2200 };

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

  /**
   * Saves an uploaded image: checked by its bytes (not the name), turned upright, shrunk to the
   * size its use needs, saved as WebP, and stripped of metadata — phone photos carry the GPS
   * position where they were taken, which must never end up on a public page.
   */
  async saveImage(tenantId: string, file: Express.Multer.File | undefined, kind: ImageKind = 'photo'): Promise<string> {
    if (!file) throw new AppError('NO_FILE', 'Choose an image to upload');
    if (file.size > MAX_BYTES) throw new AppError('FILE_TOO_LARGE', 'Images must be 10 MB or smaller');
    if (!sniffImage(file.buffer)) throw new AppError('BAD_FILE_TYPE', 'Upload a PNG, JPEG or WebP image');
    let out: Buffer;
    try {
      const side = MAX_SIDE[kind];
      out = await sharp(file.buffer, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
        .rotate() // follow the camera's orientation, then forget it
        .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: kind === 'document' ? 88 : 82, alphaQuality: 90 })
        .toBuffer(); // no .withMetadata(): EXIF, GPS and ICC are dropped
    } catch {
      throw new AppError('BAD_IMAGE', 'This image could not be read — try another photo');
    }
    const name = `${randomUUID()}.webp`;
    await mkdir(join(this.root, tenantId), { recursive: true });
    await writeFile(join(this.root, tenantId, name), out);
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
