import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../common/config';

const TTL_SECONDS = 3600;

const sign = (path: string, exp: number) => createHmac('sha256', config.mediaSigningSecret).update(`${path}|${exp}`).digest('base64url');

/** A link to a stored image that works without a session for about an hour (e.g. members-only post photos). */
export function signedMediaUrl(path: string): string {
  const exp = Math.floor(Date.now() / 1000) + TTL_SECONDS;
  return `/api/public/media/${path}?exp=${exp}&sig=${sign(path, exp)}`;
}

export function verifyMediaSignature(path: string, exp: string | undefined, sig: string | undefined): boolean {
  const e = Number(exp);
  if (!sig || !Number.isInteger(e) || e < Date.now() / 1000) return false;
  const want = Buffer.from(sign(path, e));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}
