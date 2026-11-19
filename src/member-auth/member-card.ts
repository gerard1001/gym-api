import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../common/config';

/**
 * The membership card in the app: a QR code that changes every 30 seconds and is made on the
 * phone, offline. Each signed-in device gets its own secret (derived from the session and the
 * membership), so signing a device out kills its card, and a screenshot stops working after
 * about a minute.
 *
 *   prefix = "GPA1.<session id, base64url>.<member id, base64url>"
 *   step   = floor(unix seconds / 30)   (use the server time offset from GET /portal/card)
 *   mac    = base64url(HMAC-SHA256(secret, prefix + "." + step)), first 16 characters
 *   QR     = prefix + "." + step + "." + mac
 */
export const CARD_FORMAT = 'GPA1';
export const CARD_STEP_SECONDS = 30;
const MAC_LENGTH = 16;
/** Codes from up to 2 steps ago and 1 ahead are taken (slow scans, phone clocks a bit off). */
const STEPS_BACK = 2;
const STEPS_AHEAD = 1;

const uuidToB64 = (id: string) => Buffer.from(id.replace(/-/g, ''), 'hex').toString('base64url');
function b64ToUuid(s: string): string | null {
  if (!/^[A-Za-z0-9_-]{22}$/.test(s)) return null;
  const hex = Buffer.from(s, 'base64url').toString('hex');
  if (hex.length !== 32) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function cardSecret(sessionId: string, memberId: string): Buffer {
  return createHmac('sha256', config.memberCardSecret).update(`member-card:${sessionId}:${memberId}`).digest();
}

export function cardPrefix(sessionId: string, memberId: string) {
  return `${CARD_FORMAT}.${uuidToB64(sessionId)}.${uuidToB64(memberId)}`;
}

export function cardMac(secret: Buffer, prefix: string, step: number) {
  return createHmac('sha256', secret).update(`${prefix}.${step}`).digest('base64url').slice(0, MAC_LENGTH);
}

export function currentStep(nowMs = Date.now()) {
  return Math.floor(nowMs / 1000 / CARD_STEP_SECONDS);
}

/** The code the app shows right now (tests, and the web page if it ever shows the card). */
export function cardCode(sessionId: string, memberId: string, nowMs = Date.now()) {
  const prefix = cardPrefix(sessionId, memberId);
  const step = currentStep(nowMs);
  return `${prefix}.${step}.${cardMac(cardSecret(sessionId, memberId), prefix, step)}`;
}

export function isCardCode(qr: string) {
  return qr.trim().startsWith(`${CARD_FORMAT}.`);
}

export type CardCheck = { ok: true; sessionId: string; memberId: string } | { ok: false; reason: 'MALFORMED' | 'EXPIRED' | 'BAD_SIGNATURE' };

/** Checks the code's shape, signature and time; the session itself is checked by the caller. */
export function verifyCardCode(qr: string, nowMs = Date.now()): CardCheck {
  const parts = qr.trim().split('.');
  if (parts.length !== 5 || parts[0] !== CARD_FORMAT || !/^\d{1,12}$/.test(parts[3])) return { ok: false, reason: 'MALFORMED' };
  const sessionId = b64ToUuid(parts[1]);
  const memberId = b64ToUuid(parts[2]);
  if (!sessionId || !memberId) return { ok: false, reason: 'MALFORMED' };
  const step = Number(parts[3]);
  const now = currentStep(nowMs);
  const prefix = parts.slice(0, 3).join('.');
  const expected = Buffer.from(cardMac(cardSecret(sessionId, memberId), prefix, step));
  const given = Buffer.from(parts[4]);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'BAD_SIGNATURE' };
  if (step < now - STEPS_BACK || step > now + STEPS_AHEAD) return { ok: false, reason: 'EXPIRED' };
  return { ok: true, sessionId, memberId };
}
