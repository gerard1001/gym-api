import { ForbiddenException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma, type MemberConsent, type OutboundMessage } from '@prisma/client';
import type { z } from 'zod';
import {
  addDays,
  type MessageChannel,
  type MessagePurpose,
  type memberConsentSchema,
  type messageListQuerySchema,
  type sendMemberMessageSchema,
  type testMessageSchema,
} from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { config } from '../common/config';
import { ctx, currentTenant, gymToday, hasPermission } from '../common/request-context';
import { zonedDayStart } from '../common/tz';
import { makeProvider, mapTwilioStatus, twilioErrorText, type MessageProvider } from './providers';
import { newToken } from '../common/crypto';
import { TemplatesService } from './templates.service';
import { SaasService } from '../saas/saas.service';
import { PushService } from '../push/push.service';

const CHANNELS: MessageChannel[] = ['WHATSAPP', 'SMS'];
/** Later statuses never go back to earlier ones (callbacks can arrive out of order). */
const RANK: Record<string, number> = { QUEUED: 0, SENT: 1, DELIVERED: 2, READ: 3 };
const STOP_WORDS = new Set(['stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit', 'hagarika', 'arret', 'arrêt']);
const START_WORDS = new Set(['start', 'unstop', 'yes', 'subscribe']);

/** Thrown to automated senders (retryLater) for a passing problem; nothing was recorded. */
export class RetryLater extends Error {
  constructor(readonly code: 'DAILY_LIMIT' | 'CHANNEL_OFF') {
    super(code);
  }
}

export type SendOptions = {
  kind?: string;
  idempotencyKey?: string | null;
  /** Automated sends record SKIPPED instead of failing the request. */
  skipQuietly?: boolean;
  /** With skipQuietly: don't record passing problems (daily limit, channel off), so a later run retries. */
  retryLater?: boolean;
};

/**
 * WhatsApp / SMS to members through one provider (Twilio, or the server log when not set up).
 * Every attempt is logged, including the ones not sent and why (no consent, channel off, daily
 * limit). Delivery status comes back through the Twilio callback when PUBLIC_API_URL is set.
 */
@Injectable()
export class MessagingService {
  private readonly log = new Logger(MessagingService.name);
  private readonly provider: MessageProvider = makeProvider();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly templates: TemplatesService,
    private readonly saas: SaasService,
    private readonly push: PushService,
  ) {}

  /** WhatsApp + SMS sent today in the gym (app notifications are free and not counted). */
  private sentToday() {
    return this.prisma.db.outboundMessage.count({
      where: { createdAt: { gte: zonedDayStart(gymToday(), currentTenant().timezone) }, status: { not: 'SKIPPED' }, channel: { not: 'PUSH' } },
    });
  }

  /** The gym sends automatic messages as app notifications when the member has the app. */
  private async pushReady(phone: string) {
    const t = await this.prisma.system.tenant.findUnique({ where: { id: currentTenant().id }, select: { pushFirst: true } });
    return !!t?.pushFirst && (await this.push.memberHasApp(phone));
  }

  // ---------- Setup ----------

  async status() {
    const channels = this.provider.channels();
    const sentToday = await this.sentToday();
    const t = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: currentTenant().id }, select: { pushFirst: true } });
    return {
      /** twilio, or log (messages only written to the server log). */
      provider: this.provider.name,
      channels: {
        WHATSAPP: { enabled: channels.includes('WHATSAPP'), sandbox: this.provider.name === 'twilio' && config.twilio.whatsappSandbox },
        SMS: { enabled: channels.includes('SMS') },
      },
      /** Delivery status and STOP replies come back (PUBLIC_API_URL set). */
      callbacks: !!config.publicApiUrl,
      /** Images (e.g. the member's QR code) can be sent on WhatsApp. */
      images: channels.includes('WHATSAPP') && this.canSendMedia,
      dailyLimit: config.messagesPerGymPerDay,
      sentToday,
      push: { provider: this.push.provider.name, pushFirst: t.pushFirst, membersWithApp: await this.push.membersWithApp(currentTenant().id) },
    };
  }

  // ---------- Consent ----------

  private presentConsent(channel: MessageChannel, c: MemberConsent | undefined) {
    return {
      channel,
      utility: c?.utility ?? true,
      marketing: c?.marketing ?? false,
      /** null = never changed (defaults). */
      source: c?.source ?? null,
      updatedAt: c?.updatedAt ?? null,
    };
  }

  private async member(memberId: string) {
    const m = await this.prisma.db.member.findUnique({ where: { id: memberId }, select: { id: true, fullName: true, phone: true, archivedAt: true, mergedIntoId: true } });
    if (!m || m.mergedIntoId) throw notFound('Member');
    return m;
  }

  async consents(memberId: string) {
    await this.member(memberId);
    const rows = await this.prisma.db.memberConsent.findMany({ where: { memberId } });
    return CHANNELS.map((ch) => this.presentConsent(ch, rows.find((r) => r.channel === ch)));
  }

  async setConsent(memberId: string, input: z.infer<typeof memberConsentSchema>) {
    const m = await this.member(memberId);
    const data = { ...(input.utility !== undefined ? { utility: input.utility } : {}), ...(input.marketing !== undefined ? { marketing: input.marketing } : {}), source: 'STAFF', updatedById: ctx().userId ?? null };
    await this.prisma.db.$transaction(async (tx) => {
      await tx.memberConsent.upsert({
        where: { memberId_channel: { memberId, channel: input.channel } },
        create: { tenantId: currentTenant().id, memberId, channel: input.channel, utility: input.utility ?? true, marketing: input.marketing ?? false, source: 'STAFF', updatedById: ctx().userId ?? null },
        update: data,
      });
      await this.audit.log(
        { action: 'member.consent_changed', entityType: 'Member', entityId: memberId, summary: `Changed ${input.channel} messages for ${m.fullName}`, after: input },
        tx,
      );
    });
    return this.consents(memberId);
  }

  // ---------- Sending ----------

  private callbackUrl() {
    return config.publicApiUrl ? `${config.publicApiUrl}/api/webhooks/twilio/status` : null;
  }

  private present(m: OutboundMessage & { member?: { id: string; fullName: string; memberNumber: string } | null }, names?: Map<string, string>) {
    return {
      id: m.id,
      member: m.member ?? null,
      channel: m.channel,
      purpose: m.purpose,
      to: m.to,
      body: m.body,
      contentSid: m.contentSid,
      variables: (m.variables as Record<string, string> | null) ?? null,
      mediaUrl: m.mediaUrl,
      kind: m.kind,
      status: m.status,
      provider: m.provider,
      errorCode: m.errorCode,
      errorMessage: m.errorMessage,
      sentBy: m.sentById ? (names?.get(m.sentById) ?? null) : null,
      sentAt: m.sentAt,
      deliveredAt: m.deliveredAt,
      readAt: m.readAt,
      createdAt: m.createdAt,
    };
  }

  /**
   * Logs and sends one message. Problems the caller can fix (no consent, channel off, daily limit)
   * throw for manual sends; automated sends (skipQuietly) record them as SKIPPED.
   */
  private async deliver(
    row: {
      memberId: string | null;
      channel: MessageChannel | 'PUSH';
      purpose: MessagePurpose;
      to: string;
      body?: string | null;
      contentSid?: string | null;
      variables?: Record<string, string> | null;
      mediaUrl?: string | null;
    },
    opts: SendOptions,
    blocker: { code: string; message: string; status: number } | null,
  ) {
    const tenant = currentTenant();
    const kind = opts.kind ?? 'manual';
    if (opts.idempotencyKey) {
      const seen = await this.prisma.db.outboundMessage.findUnique({ where: { tenantId_idempotencyKey: { tenantId: tenant.id, idempotencyKey: opts.idempotencyKey } } });
      if (seen) return { message: seen, replayed: true };
    }
    const isPush = row.channel === 'PUSH';
    // Checks every send must pass, in order (app notifications are free: no limits).
    if (!blocker && !isPush && !this.provider.channels().includes(row.channel as MessageChannel))
      blocker = { code: 'CHANNEL_OFF', message: `${row.channel === 'WHATSAPP' ? 'WhatsApp' : 'SMS'} is not set up`, status: HttpStatus.CONFLICT };
    if (!blocker && !isPush) {
      const sentToday = await this.sentToday();
      if (sentToday >= config.messagesPerGymPerDay)
        blocker = {
          code: 'DAILY_LIMIT',
          message: `The daily limit of ${config.messagesPerGymPerDay} messages is reached`,
          status: HttpStatus.TOO_MANY_REQUESTS,
        };
    }
    if (!blocker && !isPush) {
      // The GymPin plan's monthly allowance.
      try {
        await this.saas.assertCanAdd('messages');
      } catch (e) {
        if (e instanceof AppError) blocker = { code: 'PLAN_LIMIT', message: e.message, status: HttpStatus.PAYMENT_REQUIRED };
        else throw e;
      }
    }
    const base = {
      tenantId: tenant.id,
      memberId: row.memberId,
      channel: row.channel,
      purpose: row.purpose,
      to: row.to,
      body: row.body ?? null,
      contentSid: row.contentSid ?? null,
      variables: row.variables ?? Prisma.DbNull,
      mediaUrl: row.mediaUrl ?? null,
      kind,
      provider: isPush ? this.push.provider.name : this.provider.name,
      idempotencyKey: opts.idempotencyKey ?? null,
      sentById: ctx().userId ?? null,
    };
    if (blocker) {
      if (!opts.skipQuietly) throw new AppError(blocker.code, blocker.message, blocker.status);
      // Automated sends: a passing problem (limit reached, channel off) is not recorded, so the
      // same idempotency key can go out on a later run.
      if (opts.retryLater && (blocker.code === 'DAILY_LIMIT' || blocker.code === 'CHANNEL_OFF')) throw new RetryLater(blocker.code);
      const skipped = await this.prisma.db.outboundMessage.create({ data: { ...base, status: 'SKIPPED', errorCode: blocker.code, errorMessage: blocker.message } });
      return { message: skipped, replayed: false };
    }
    let created: OutboundMessage;
    try {
      created = await this.prisma.db.outboundMessage.create({ data: { ...base, status: 'QUEUED' } });
    } catch (e) {
      // Same idempotency key sent twice at once.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && opts.idempotencyKey) {
        const seen = await this.prisma.db.outboundMessage.findUniqueOrThrow({ where: { tenantId_idempotencyKey: { tenantId: tenant.id, idempotencyKey: opts.idempotencyKey } } });
        return { message: seen, replayed: true };
      }
      throw e;
    }
    if (isPush) {
      const r = await this.push.sendToPhone(row.to, {
        title: tenant.name,
        body: row.body ?? '',
        data: { kind, tenantId: tenant.id, ...(row.memberId ? { memberId: row.memberId } : {}), messageId: created.id },
      });
      const updated = await this.prisma.db.outboundMessage.update({
        where: { id: created.id },
        data: r.sent
          ? { status: 'SENT', sentAt: new Date() }
          : {
              status: 'FAILED',
              errorCode: r.error === 'NO_APP' ? 'NO_APP' : 'PUSH_FAILED',
              errorMessage: r.error === 'NO_APP' ? 'The member is not signed in to the GymPin app' : (r.error ?? 'Not delivered'),
            },
      });
      return { message: updated, replayed: false };
    }
    const result = await this.provider.send(
      { channel: row.channel as MessageChannel, to: row.to, body: row.body, contentSid: row.contentSid, variables: row.variables, mediaUrl: row.mediaUrl },
      this.callbackUrl(),
    );
    const updated = await this.prisma.db.outboundMessage.update({
      where: { id: created.id },
      data: result.ok
        ? { status: result.status, providerId: result.providerId, sentAt: new Date(), body: row.body ?? result.body ?? null }
        : { status: 'FAILED', errorCode: result.errorCode, errorMessage: result.errorMessage.slice(0, 500) },
    });
    if (!result.ok) this.log.warn(`Message ${created.id} failed: ${result.errorCode} ${result.errorMessage}`);
    return { message: updated, replayed: false };
  }

  // ---------- Images ----------

  /** Whether images can be sent: Twilio must be able to fetch them (PUBLIC_API_URL), unless only logging. */
  get canSendMedia() {
    return this.provider.name === 'log' || !!config.publicApiUrl;
  }

  /** Stores an image for one hour and returns the public URL WhatsApp fetches it from. */
  async storeMedia(data: Buffer, contentType: string) {
    // Drop expired ones on the way.
    await this.prisma.system.messageMedia.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    const token = newToken(32);
    await this.prisma.db.messageMedia.create({ data: { tenantId: currentTenant().id, token, contentType, data: new Uint8Array(data), expiresAt: new Date(Date.now() + 60 * 60_000) } });
    return `${config.publicApiUrl || `http://localhost:${config.port}`}/api/media/${token}`;
  }

  /** Public image by token, while not expired. */
  async media(token: string) {
    const m = await this.prisma.system.messageMedia.findUnique({ where: { token } });
    if (!m || m.expiresAt < new Date()) return null;
    await this.prisma.system.messageMedia.update({ where: { id: m.id }, data: { fetchCount: { increment: 1 } } });
    return m;
  }

  /**
   * Checks a manual send can go ahead (archived, consent, channel), so a caller can stop before
   * doing anything it cannot undo (e.g. issuing a new QR code).
   */
  async assertCanMessage(memberId: string, channel: MessageChannel, purpose: MessagePurpose) {
    const m = await this.member(memberId);
    if (m.archivedAt) throw new AppError('MEMBER_ARCHIVED', 'Restore this member before messaging them', HttpStatus.CONFLICT);
    if (!(await this.allowed(memberId, channel, purpose)))
      throw new AppError('NO_CONSENT', `${m.fullName} opted out of ${channel} messages`, HttpStatus.CONFLICT);
    if (!this.provider.channels().includes(channel))
      throw new AppError('CHANNEL_OFF', `${channel === 'WHATSAPP' ? 'WhatsApp' : 'SMS'} is not set up`, HttpStatus.CONFLICT);
    const sentToday = await this.sentToday();
    if (sentToday >= config.messagesPerGymPerDay)
      throw new AppError('DAILY_LIMIT', `The daily limit of ${config.messagesPerGymPerDay} messages is reached`, HttpStatus.TOO_MANY_REQUESTS);
    return m;
  }

  /** Sends to a member after assertCanMessage (manual, logged and audited). */
  async sendChecked(
    memberId: string,
    msg: { channel: MessageChannel; body: string; mediaUrl?: string | null },
    kind: string,
  ) {
    const m = await this.member(memberId);
    const { message } = await this.deliver({ memberId, to: m.phone, purpose: 'UTILITY', ...msg }, { kind }, null);
    await this.audit.log({ action: 'message.sent', entityType: 'Member', entityId: memberId, summary: `${msg.channel} ${kind} to ${m.fullName} (${message.status.toLowerCase()})` });
    return this.get(message.id);
  }

  /** Whether a member accepts this kind of message on this channel. */
  /**
   * The channel to use for an automated message: the preferred one if it is set up and the member
   * accepts it, else SMS when fallback is on; null when neither works (recorded as a skip by the caller).
   */
  async pickChannel(memberId: string, purpose: MessagePurpose, preferred: MessageChannel, smsFallback: boolean): Promise<MessageChannel | null> {
    // With the app, the message goes as a notification even when WhatsApp / SMS isn't set up.
    const m = await this.member(memberId);
    const app = await this.pushReady(m.phone);
    const ok = async (ch: MessageChannel) => (app || this.provider.channels().includes(ch)) && (await this.allowed(memberId, ch, purpose));
    if (await ok(preferred)) return preferred;
    if (preferred === 'WHATSAPP' && smsFallback && (await ok('SMS'))) return 'SMS';
    return null;
  }

  private async allowed(memberId: string, channel: MessageChannel, purpose: MessagePurpose) {
    const c = await this.prisma.db.memberConsent.findUnique({ where: { memberId_channel: { memberId, channel } } });
    return purpose === 'MARKETING' ? (c?.marketing ?? false) : (c?.utility ?? true);
  }

  /** For reminders and receipts (step 3): never throws for consent / limits, records SKIPPED. */
  async sendToMemberInternal(
    memberId: string,
    msg: { channel: MessageChannel; purpose: MessagePurpose; body?: string | null; contentSid?: string | null; variables?: Record<string, string> | null },
    opts: SendOptions,
  ) {
    const m = await this.member(memberId);
    const ok = await this.allowed(memberId, msg.channel, msg.purpose);
    const blocker = m.archivedAt
      ? { code: 'MEMBER_ARCHIVED', message: 'Member is archived', status: HttpStatus.CONFLICT }
      : !ok
        ? { code: 'NO_CONSENT', message: `${m.fullName} does not accept ${msg.purpose === 'MARKETING' ? 'offers' : 'messages'} on ${msg.channel}`, status: HttpStatus.CONFLICT }
        : null;
    // Members with the app get a notification (free); WhatsApp / SMS only when that fails.
    // The member's consent for the channel still applies (STOP on WhatsApp stops these too).
    if (!blocker && msg.body && (await this.pushReady(m.phone))) {
      const pushed = await this.deliver({ memberId, to: m.phone, purpose: msg.purpose, channel: 'PUSH', body: msg.body }, { skipQuietly: true, ...opts }, null);
      if (pushed.replayed || pushed.message.status !== 'FAILED') return pushed;
      return this.deliver(
        { memberId, to: m.phone, ...msg },
        { skipQuietly: true, ...opts, idempotencyKey: opts.idempotencyKey ? `${opts.idempotencyKey}:fallback` : null },
        null,
      );
    }
    return this.deliver({ memberId, to: m.phone, ...msg }, { skipQuietly: true, ...opts }, blocker);
  }

  async sendToMember(memberId: string, input: z.infer<typeof sendMemberMessageSchema>, idempotencyKey?: string) {
    // A template brings its own text (filled in for the member) and purpose.
    let content: { body?: string | null; contentSid?: string | null; variables?: Record<string, string> | null } = input;
    let purpose = input.purpose;
    let kind = 'manual';
    if (input.templateKey) {
      const language = await this.templates.languageFor(memberId);
      const t = await this.templates.resolve(input.templateKey, input.templateName, language);
      if (!t) throw new AppError('TEMPLATE_OFF', 'This message is switched off in the templates', HttpStatus.CONFLICT);
      content = this.templates.render(t, await this.templates.valuesFor(memberId, {}, { forBody: t.body, send: true, language }), input.channel);
      purpose = t.purpose;
      kind = input.templateKey === 'CUSTOM' ? `template:${t.name}`.slice(0, 80) : `template.${input.templateKey.toLowerCase()}`;
    }
    if (purpose === 'MARKETING' && !hasPermission('messages.marketing')) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to send offers' });
    }
    const m = await this.member(memberId);
    if (m.archivedAt) throw new AppError('MEMBER_ARCHIVED', 'Restore this member before messaging them', HttpStatus.CONFLICT);
    if (!(await this.allowed(memberId, input.channel, purpose))) {
      throw new AppError(
        'NO_CONSENT',
        purpose === 'MARKETING' ? `${m.fullName} has not agreed to receive offers on ${input.channel}` : `${m.fullName} opted out of ${input.channel} messages`,
        HttpStatus.CONFLICT,
      );
    }
    const { message, replayed } = await this.deliver(
      { memberId, channel: input.channel, purpose, to: m.phone, body: content.body, contentSid: content.contentSid, variables: content.variables },
      { kind, idempotencyKey: idempotencyKey ? `manual:${idempotencyKey}` : null },
      null,
    );
    if (!replayed) {
      await this.audit.log({ action: 'message.sent', entityType: 'Member', entityId: memberId, summary: `${input.channel} message to ${m.fullName} (${message.status.toLowerCase()})` });
    }
    return { ...(await this.get(message.id)), replayed };
  }


  /** Check the setup by sending to any number (not linked to a member). */
  async test(input: z.infer<typeof testMessageSchema>) {
    const { message } = await this.deliver(
      { memberId: null, channel: input.channel, purpose: 'UTILITY', to: input.to, body: input.body, contentSid: input.contentSid, variables: input.variables },
      { kind: 'test' },
      null,
    );
    await this.audit.log({ action: 'message.test', entityType: 'OutboundMessage', entityId: message.id, summary: `Test ${input.channel} message (${message.status.toLowerCase()})` });
    return this.get(message.id);
  }

  // ---------- Reading ----------

  private async names(ids: (string | null)[]) {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const users = unique.length ? await this.prisma.system.user.findMany({ where: { id: { in: unique } }, select: { id: true, fullName: true } }) : [];
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  async get(id: string) {
    const m = await this.prisma.db.outboundMessage.findUnique({ where: { id }, include: { member: { select: { id: true, fullName: true, memberNumber: true } } } });
    if (!m) throw notFound('Message');
    return this.present(m, await this.names([m.sentById]));
  }

  async list(q: z.infer<typeof messageListQuerySchema>) {
    const tz = currentTenant().timezone;
    const today = gymToday();
    const from = q.from ?? addDays(today, -30);
    const to = q.to ?? today;
    const where: Prisma.OutboundMessageWhereInput = {
      createdAt: { gte: zonedDayStart(from, tz), lt: zonedDayStart(addDays(to, 1), tz) },
      ...(q.memberId ? { memberId: q.memberId } : {}),
      ...(q.channel ? { channel: q.channel } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.kind ? { kind: q.kind } : {}),
    };
    const [rows, total, byStatus] = await Promise.all([
      this.prisma.db.outboundMessage.findMany({
        where,
        include: { member: { select: { id: true, fullName: true, memberNumber: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.db.outboundMessage.count({ where }),
      this.prisma.db.outboundMessage.groupBy({ by: ['status'], where, _count: { _all: true } }),
    ]);
    const names = await this.names(rows.map((r) => r.sentById));
    return {
      from,
      to,
      items: rows.map((r) => this.present(r, names)),
      total,
      page: q.page,
      pageSize: q.pageSize,
      /** Count per status over the whole filter. */
      byStatus: Object.fromEntries(byStatus.map((b) => [b.status, b._count._all])) as Partial<Record<OutboundMessage['status'], number>>,
    };
  }

  // ---------- Provider callbacks (no gym session: unscoped client) ----------

  /** Twilio delivery status. Never moves back (e.g. a late "sent" after "delivered"). */
  async onStatus(p: Record<string, string>) {
    const sid = p.MessageSid ?? p.SmsSid;
    const status = mapTwilioStatus(p.MessageStatus ?? p.SmsStatus ?? '');
    if (!sid || !status) return;
    const msg = await this.prisma.system.outboundMessage.findUnique({ where: { providerId: sid } });
    if (!msg) return;
    const failed = status === 'FAILED' || status === 'UNDELIVERED';
    if (!failed && (RANK[status] ?? 0) <= (RANK[msg.status] ?? -1)) return;
    if (msg.status === 'READ' && failed) return;
    await this.prisma.system.outboundMessage.update({
      where: { id: msg.id },
      data: {
        status,
        ...(status === 'DELIVERED' && !msg.deliveredAt ? { deliveredAt: new Date() } : {}),
        ...(status === 'READ' ? { readAt: new Date(), deliveredAt: msg.deliveredAt ?? new Date() } : {}),
        ...(failed ? { errorCode: p.ErrorCode ?? null, errorMessage: twilioErrorText(p.ErrorCode, p.ErrorMessage ?? 'Not delivered') } : {}),
      },
    });
  }

  /** A member wrote to us: STOP opts them out of that channel (in every gym they belong to), START opts back in. */
  async onInbound(p: Record<string, string>) {
    const from = (p.From ?? '').trim();
    const channel: MessageChannel = from.startsWith('whatsapp:') ? 'WHATSAPP' : 'SMS';
    const phone = from.replace(/^whatsapp:/, '');
    const word = (p.Body ?? '').trim().toLowerCase().replace(/[^a-zâ-ž]/g, '');
    const stop = STOP_WORDS.has(word);
    const start = START_WORDS.has(word);
    if (!phone || (!stop && !start)) return { action: 'none' as const };
    const members = await this.prisma.system.member.findMany({ where: { phone, mergedIntoId: null }, select: { id: true, tenantId: true, fullName: true } });
    for (const m of members) {
      await this.prisma.system.memberConsent.upsert({
        where: { memberId_channel: { memberId: m.id, channel } },
        create: { tenantId: m.tenantId, memberId: m.id, channel, utility: start, marketing: false, source: 'MEMBER_REPLY' },
        update: { utility: start, ...(stop ? { marketing: false } : {}), source: 'MEMBER_REPLY', updatedById: null },
      });
      await this.audit.log({ tenantId: m.tenantId, action: stop ? 'member.opted_out' : 'member.opted_in', entityType: 'Member', entityId: m.id, summary: `${m.fullName} replied "${word.toUpperCase()}" on ${channel}` });
    }
    return { action: stop ? ('stop' as const) : ('start' as const), members: members.length };
  }
}
