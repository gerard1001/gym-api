import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { effectivePermissions, isLanguage, type Language, type Permission, type PushData, type pushDeviceSchema } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { makePushProvider, type PushMessage, type PushProvider } from './push.provider';

export type PushOwner = { memberSessionId: string } | { sessionId: string };
export type PushContent = { title: string; body: string; data: PushData };
export type PushResult = { devices: number; sent: number; error: string | null };

/** Longest text shown in a notification (phones cut the rest anyway). */
const MAX_BODY = 500;

/**
 * App notifications (GymPin app, through Expo). A device belongs to one signed-in session, member
 * or staff, so signing out, revoking the session or its expiry stops notifications to it.
 * Phones where the app is gone (DeviceNotRegistered) are switched off automatically.
 */
@Injectable()
export class PushService {
  private readonly log = new Logger(PushService.name);
  readonly provider: PushProvider = makePushProvider();

  constructor(private readonly prisma: PrismaService) {}

  /** Devices are not gym data (a member's phone covers all their gyms): system client. */
  private get db() {
    return this.prisma.system;
  }

  /** This session's device gets notifications; the same token moves here from any other session. */
  async register(owner: PushOwner, input: z.infer<typeof pushDeviceSchema>) {
    const owners =
      'memberSessionId' in owner ? { memberSessionId: owner.memberSessionId, sessionId: null } : { sessionId: owner.sessionId, memberSessionId: null };
    const d = await this.db.pushDevice.upsert({
      where: { token: input.token },
      create: { token: input.token, platform: input.platform, ...owners },
      update: { platform: input.platform, ...owners, disabledAt: null, lastError: null },
    });
    return { id: d.id, platform: d.platform as 'ios' | 'android', createdAt: d.createdAt };
  }

  /** No more notifications for this session (one token, or all of the session's devices). */
  async unregister(owner: PushOwner, token?: string) {
    await this.db.pushDevice.deleteMany({ where: { ...owner, ...(token ? { token } : {}) } });
    return { ok: true };
  }

  private memberDevicesWhere(phones: string[]): Prisma.PushDeviceWhereInput {
    return { disabledAt: null, memberSession: { phone: { in: phones }, revokedAt: null, expiresAt: { gt: new Date() } } };
  }

  /** Whether this phone has the app signed in somewhere (so a push can replace WhatsApp/SMS). */
  async memberHasApp(phone: string) {
    return (await this.db.pushDevice.count({ where: this.memberDevicesWhere([phone]) })) > 0;
  }

  /** How many of the gym's members have the app with notifications (for the messaging page). */
  async membersWithApp(tenantId: string) {
    const devices = await this.db.pushDevice.findMany({
      where: { disabledAt: null, memberSession: { revokedAt: null, expiresAt: { gt: new Date() } } },
      select: { memberSession: { select: { phone: true } } },
    });
    const phones = [...new Set(devices.map((d) => d.memberSession!.phone))];
    if (!phones.length) return 0;
    return this.db.member.count({ where: { tenantId, phone: { in: phones }, archivedAt: null, mergedIntoId: null } });
  }

  /** To every signed-in device of a member's phone. */
  async sendToPhone(phone: string, content: PushContent): Promise<PushResult> {
    const devices = await this.db.pushDevice.findMany({ where: this.memberDevicesWhere([phone]), select: { id: true, token: true } });
    return this.deliver(devices, content);
  }

  /**
   * To the staff of a gym who have this permission, on their signed-in devices, each in their
   * language (their own, else the gym's). Never throws.
   */
  async notifyStaff(tenantId: string, permission: Permission, content: (language: Language) => PushContent) {
    try {
      const staff = await this.db.staffMembership.findMany({
        where: { tenantId, status: 'ACTIVE' },
        select: { userId: true, role: true, grants: true, revokes: true, tenant: { select: { defaultLanguage: true } } },
      });
      const allowed = staff.filter((s) => effectivePermissions(s.role, s.grants, s.revokes).includes(permission));
      if (!allowed.length) return { devices: 0, sent: 0, error: null };
      const gym: Language = isLanguage(allowed[0].tenant.defaultLanguage) ? allowed[0].tenant.defaultLanguage : 'en';
      const devices = await this.db.pushDevice.findMany({
        where: { disabledAt: null, session: { userId: { in: allowed.map((s) => s.userId) }, revokedAt: null, expiresAt: { gt: new Date() }, user: { status: 'ACTIVE' } } },
        select: { id: true, token: true, session: { select: { user: { select: { language: true } } } } },
      });
      const byLanguage = new Map<Language, { id: string; token: string }[]>();
      for (const d of devices) {
        const own = d.session?.user.language;
        const l = isLanguage(own) ? own : gym;
        byLanguage.set(l, [...(byLanguage.get(l) ?? []), { id: d.id, token: d.token }]);
      }
      if (!byLanguage.size) return this.deliver([], content(gym));
      const results = await Promise.all([...byLanguage].map(([l, ds]) => this.deliver(ds, content(l))));
      const sent = results.reduce((n, r) => n + r.sent, 0);
      return { devices: devices.length, sent, error: sent ? null : (results.find((r) => r.error)?.error ?? null) };
    } catch (e) {
      this.log.warn(`Staff notification failed: ${e instanceof Error ? e.message : String(e)}`);
      return { devices: 0, sent: 0, error: 'failed' };
    }
  }

  private async deliver(devices: { id: string; token: string }[], content: PushContent): Promise<PushResult> {
    if (!devices.length) return { devices: 0, sent: 0, error: 'NO_APP' };
    const body = content.body.length > MAX_BODY ? `${content.body.slice(0, MAX_BODY - 1)}…` : content.body;
    const messages: PushMessage[] = devices.map((d) => ({ to: d.token, title: content.title.slice(0, 100), body, data: content.data }));
    const tickets = await this.provider.send(messages);
    const now = new Date();
    const ok = devices.filter((_, i) => tickets[i]?.ok).map((d) => d.id);
    if (ok.length) await this.db.pushDevice.updateMany({ where: { id: { in: ok } }, data: { lastSentAt: now, lastError: null } });
    let error: string | null = null;
    for (const [i, t] of tickets.entries()) {
      if (t.ok) continue;
      error = t.error;
      await this.db.pushDevice.update({ where: { id: devices[i].id }, data: { lastError: t.error, ...(t.unregistered ? { disabledAt: now } : {}) } });
    }
    return { devices: devices.length, sent: ok.length, error: ok.length ? null : error };
  }
}
