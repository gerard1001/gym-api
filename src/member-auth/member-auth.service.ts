import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { PushService } from '../push/push.service';
import { CARD_FORMAT, CARD_STEP_SECONDS, cardPrefix, cardSecret } from './member-card';
import type { MemberSession } from '@prisma/client';
import type { Request, Response } from 'express';
import { randomInt, timingSafeEqual } from 'node:crypto';
import type { z } from 'zod';
import { formatPhone, isLanguage, todayInTimezone, type Language, type pushDeviceSchema } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppError } from '../common/errors';
import { config } from '../common/config';
import { newToken, sha256 } from '../common/crypto';
import { wantsToken } from '../auth/session.service';
import { makeProvider } from '../messaging/providers';
import { SUBS_FOR_SUMMARY, summarize } from '../members/membership.util';
import { readableAccent } from '../mail/brand';

const CODE_TTL_MINUTES = 10;
const RESEND_SECONDS = 60;
const MAX_CODES_PER_HOUR = 5;
const MAX_ATTEMPTS = 5;
const TOUCH_EVERY_MS = 5 * 60_000;
/** Member tokens look different from staff tokens (easier to spot in logs and support). */
const TOKEN_PREFIX = 'gpm_';

/** "+250 7** *** 456" */
export function maskPhone(e164: string) {
  const f = formatPhone(e164);
  const digits = [...f].filter((c) => /\d/.test(c)).length;
  let seen = 0;
  return [...f].map((c) => (/\d/.test(c) ? (++seen > 4 && seen <= digits - 3 ? '*' : c) : c)).join('');
}

/**
 * Member login with a phone number and a 6-digit code (SMS, or WhatsApp). A session belongs to
 * the phone, so one login covers every gym where that number is a member. Works for the app
 * (Bearer token) and the web (httpOnly cookie).
 */
@Injectable()
export class MemberAuthService {
  private readonly log = new Logger('MemberAuth');
  private readonly provider = makeProvider();

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
  ) {}

  private get db() {
    return this.prisma.system;
  }

  /** The memberships of a phone: active gyms, member not archived or merged. */
  async memberships(phone: string) {
    const rows = await this.db.member.findMany({
      where: { phone, archivedAt: null, mergedIntoId: null, tenant: { status: 'ACTIVE' } },
      include: {
        subscriptions: SUBS_FOR_SUMMARY,
        tenant: { select: { id: true, name: true, slug: true, timezone: true, expiringSoonDays: true, logoPath: true, brandColor: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((m) => {
      const s = summarize(m.subscriptions, todayInTimezone(m.tenant.timezone), m.tenant.expiringSoonDays);
      return {
        memberId: m.id,
        fullName: m.fullName,
        memberNumber: m.memberNumber,
        gym: {
          id: m.tenant.id,
          name: m.tenant.name,
          slug: m.tenant.slug,
          logoUrl: m.tenant.logoPath ? `/api/public/brand/${m.tenant.id}/logo.png` : null,
          brandColor: readableAccent(m.tenant.brandColor),
        },
        membership: { status: s.status, validUntil: s.validUntil, daysLeft: s.daysLeft, currentPlan: s.currentPlan },
      };
    });
  }

  /**
   * Sends a login code. The answer never says whether the number is a member anywhere (nobody can
   * probe that); a code is only really sent to members' numbers (nobody can run up the SMS bill).
   */
  async requestCode(phone: string, channel: 'SMS' | 'WHATSAPP', ip: string | null) {
    const now = Date.now();
    const recent = await this.db.memberLoginCode.findMany({ where: { phone, createdAt: { gte: new Date(now - 3_600_000) } }, orderBy: { createdAt: 'desc' } });
    const last = recent[0];
    const wait = last ? Math.ceil(RESEND_SECONDS - (now - last.createdAt.getTime()) / 1000) : 0;
    if (wait > 0)
      throw new AppError('CODE_RECENTLY_SENT', `A code was just sent — ask for another in ${wait} s`, HttpStatus.TOO_MANY_REQUESTS, {
        retryAfterSeconds: wait,
      });
    if (recent.length >= MAX_CODES_PER_HOUR) throw new AppError('TOO_MANY_CODES', 'Too many codes — try again in an hour', HttpStatus.TOO_MANY_REQUESTS);

    const expiresAt = new Date(now + CODE_TTL_MINUTES * 60_000);
    const isMember = (await this.db.member.count({ where: { phone, archivedAt: null, mergedIntoId: null, tenant: { status: 'ACTIVE' } } })) > 0;
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    // Recorded either way, so the timing and the rate limits look the same for every number.
    await this.db.memberLoginCode.create({ data: { phone, codeHash: isMember ? sha256(`${phone}:${code}`) : sha256(newToken()), channel, expiresAt, ip } });
    if (isMember) {
      if (process.env.NODE_ENV !== 'production') this.log.log(`[dev only] login code for ${phone}: ${code}`);
      const usable = this.provider.channels().includes(channel) ? channel : 'SMS';
      const r = await this.provider.send(
        {
          channel: usable,
          to: phone,
          body: `${code} is your GymPin code. It expires in ${CODE_TTL_MINUTES} minutes. Never share it — the gym will never ask for it.`,
        },
        null,
      );
      if (!r.ok) this.log.warn(`Login code to ${maskPhone(phone)} not sent: ${r.errorMessage}`);
    }
    return { sentTo: maskPhone(phone), channel, expiresAt, resendAfterSeconds: RESEND_SECONDS };
  }

  /** Checks the code and signs the device in. The token is returned to apps; browsers get a cookie. */
  async verify(input: { phone: string; code: string; deviceName?: string | null; platform?: 'ios' | 'android' | 'web'; language?: Language }, req: Request, res: Response) {
    const row = await this.db.memberLoginCode.findFirst({ where: { phone: input.phone, consumedAt: null }, orderBy: { createdAt: 'desc' } });
    const expired = new AppError('CODE_EXPIRED', 'This code has expired — ask for a new one', HttpStatus.BAD_REQUEST, { fieldErrors: { code: 'Expired' } });
    if (!row || row.expiresAt < new Date() || row.attempts >= MAX_ATTEMPTS) throw expired;
    const a = Buffer.from(sha256(`${input.phone}:${input.code}`));
    const b = Buffer.from(row.codeHash);
    if (!(a.length === b.length && timingSafeEqual(a, b))) {
      const u = await this.db.memberLoginCode.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
      const left = Math.max(0, MAX_ATTEMPTS - u.attempts);
      throw new AppError(
        'CODE_WRONG',
        left ? `That code is not right — ${left} ${left === 1 ? 'try' : 'tries'} left` : 'Too many wrong codes — ask for a new one',
        HttpStatus.BAD_REQUEST,
        {
          fieldErrors: { code: 'Wrong code' },
          attemptsLeft: left,
        },
      );
    }
    const used = await this.db.memberLoginCode.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: new Date() } });
    if (!used.count) throw expired;
    const memberships = await this.memberships(input.phone);
    if (!memberships.length)
      throw new AppError('NO_MEMBERSHIP', 'This number is not a member of any gym on GymPin — ask your gym to add you', HttpStatus.FORBIDDEN);

    // The app's language becomes theirs where no language was chosen yet.
    if (input.language) await this.db.member.updateMany({ where: { phone: input.phone, language: null, archivedAt: null, mergedIntoId: null }, data: { language: input.language } });

    const token = `${TOKEN_PREFIX}${newToken()}`;
    const expiresAt = new Date(Date.now() + config.memberSessionTtlDays * 86_400_000);
    const session = await this.db.memberSession.create({
      data: {
        tokenHash: sha256(token),
        phone: input.phone,
        selectedMemberId: memberships[0].memberId,
        deviceName: input.deviceName ?? null,
        platform: input.platform ?? (wantsToken(req) ? null : 'web'),
        ip: req.ip ?? null,
        userAgent: req.headers['user-agent']?.slice(0, 300) ?? null,
        expiresAt,
      },
    });
    res.cookie(config.memberSessionCookie, token, { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, expires: expiresAt, path: '/' });
    return {
      ...(wantsToken(req) ? { token, tokenType: 'Bearer' as const } : {}),
      sessionId: session.id,
      expiresAt,
      selectedMemberId: session.selectedMemberId,
      memberships,
    };
  }

  /** The member session of a request (Bearer gpm_… or cookie), or null. */
  async resolve(req: Request): Promise<MemberSession | null> {
    const header = req.headers.authorization;
    const bearer = header?.startsWith(`Bearer ${TOKEN_PREFIX}`) ? header.slice(7).trim() : null;
    const token = bearer ?? ((req as unknown as { cookies?: Record<string, string> }).cookies?.[config.memberSessionCookie] || null);
    if (!token || !token.startsWith(TOKEN_PREFIX)) return null;
    const s = await this.db.memberSession.findUnique({ where: { tokenHash: sha256(token) } });
    if (!s || s.revokedAt || s.expiresAt < new Date()) return null;
    if (Date.now() - s.lastUsedAt.getTime() > TOUCH_EVERY_MS)
      void this.db.memberSession.update({ where: { id: s.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
    return s;
  }

  async require(req: Request) {
    const s = await this.resolve(req);
    if (!s) throw new AppError('MEMBER_UNAUTHENTICATED', 'Please sign in', HttpStatus.UNAUTHORIZED);
    return s;
  }

  /**
   * The membership a signed-in request acts as: X-Member-Id, else the one chosen last, else the
   * only one. Always one of this phone's memberships.
   */
  async memberFor(req: Request, s: MemberSession) {
    const asked = (req.headers['x-member-id'] as string | undefined)?.trim();
    const wanted = asked || s.selectedMemberId;
    const memberships = await this.memberships(s.phone);
    if (asked && !memberships.some((x) => x.memberId === asked)) throw new AppError('NOT_YOUR_MEMBERSHIP', 'Not one of your gyms', HttpStatus.FORBIDDEN);
    const m = memberships.find((x) => x.memberId === wanted) ?? (memberships.length === 1 ? memberships[0] : null);
    if (!m) {
      throw new AppError(
        memberships.length ? 'MEMBER_REQUIRED' : 'NO_MEMBERSHIP',
        memberships.length ? 'Choose a gym' : 'You are no longer a member of any gym on GymPin',
        HttpStatus.FORBIDDEN,
        {
          memberships: memberships.map((x) => ({ memberId: x.memberId, gym: x.gym.name })),
        },
      );
    }
    return m;
  }

  /** The member's language: the one set on their gyms (most recent change wins), else null. */
  private async languageOf(phone: string): Promise<Language | null> {
    const m = await this.db.member.findFirst({ where: { phone, archivedAt: null, mergedIntoId: null, language: { not: null } }, orderBy: { updatedAt: 'desc' }, select: { language: true } });
    return isLanguage(m?.language) ? m.language : null;
  }

  /** The member chose a language in the app / on the page: their messages from every gym use it. */
  async setLanguage(req: Request, language: Language) {
    const s = await this.require(req);
    await this.db.member.updateMany({ where: { phone: s.phone, archivedAt: null, mergedIntoId: null }, data: { language } });
    return this.me(req);
  }

  async me(req: Request) {
    const s = await this.require(req);
    const memberships = await this.memberships(s.phone);
    return {
      phone: s.phone,
      language: await this.languageOf(s.phone),
      selectedMemberId: memberships.some((m) => m.memberId === s.selectedMemberId) ? s.selectedMemberId : (memberships[0]?.memberId ?? null),
      sessionId: s.id,
      expiresAt: s.expiresAt,
      memberships,
    };
  }

  async select(req: Request, memberId: string) {
    const s = await this.require(req);
    if (!(await this.memberships(s.phone)).some((m) => m.memberId === memberId))
      throw new AppError('NOT_YOUR_MEMBERSHIP', 'Not one of your gyms', HttpStatus.FORBIDDEN);
    await this.db.memberSession.update({ where: { id: s.id }, data: { selectedMemberId: memberId } });
    return this.me(req);
  }

  async sessions(req: Request) {
    const s = await this.require(req);
    const rows = await this.db.memberSession.findMany({
      where: { phone: s.phone, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
    });
    return rows.map((r) => ({
      id: r.id,
      current: r.id === s.id,
      deviceName: r.deviceName,
      platform: r.platform as 'ios' | 'android' | 'web' | null,
      createdAt: r.createdAt,
      lastUsedAt: r.lastUsedAt,
    }));
  }

  /** Signs one of the member's devices out (e.g. a lost phone). */
  async revoke(req: Request, sessionId: string) {
    const s = await this.require(req);
    const { count } = await this.db.memberSession.updateMany({ where: { id: sessionId, phone: s.phone, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!count) throw new AppError('NOT_FOUND', 'Device not found', HttpStatus.NOT_FOUND);
    return { revoked: true as const };
  }

  /**
   * The membership cards for this device, one per gym: the app keeps them and makes the
   * rotating QR code offline (see member-card.ts). Refresh when online to update the status.
   */
  async cards(req: Request) {
    const s = await this.require(req);
    const memberships = await this.memberships(s.phone);
    return {
      serverTime: new Date(),
      format: CARD_FORMAT,
      stepSeconds: CARD_STEP_SECONDS,
      macLength: 16 as const,
      validUntil: s.expiresAt,
      cards: memberships.map((m) => ({ ...m, prefix: cardPrefix(s.id, m.memberId), secret: cardSecret(s.id, m.memberId).toString('base64url') })),
    };
  }

  /** This device gets app notifications from the member's gyms. */
  async registerPush(req: Request, input: z.infer<typeof pushDeviceSchema>) {
    const s = await this.require(req);
    return this.push.register({ memberSessionId: s.id }, input);
  }

  async unregisterPush(req: Request, token?: string) {
    const s = await this.require(req);
    return this.push.unregister({ memberSessionId: s.id }, token);
  }

  async logout(req: Request, res: Response) {
    const s = await this.resolve(req);
    if (s) await this.db.memberSession.update({ where: { id: s.id }, data: { revokedAt: new Date() } });
    res.clearCookie(config.memberSessionCookie, { path: '/' });
    return { signedOut: true as const };
  }
}
