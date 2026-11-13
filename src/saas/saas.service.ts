import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma, SaasPlan } from '@prisma/client';
import { addDays, diffDays, SAAS_FEATURE_LABELS, todayInTimezone, type SaasFeature, type SaasLimit, type SaasPayTo, type SaasStatus } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppError } from '../common/errors';
import { currentTenant } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { zonedDayStart } from '../common/tz';

export interface SaasSettings {
  trialDays: number;
  trialPlanCode: string;
  graceDays: number;
  invoiceDaysBefore: number;
  vatRate: number;
  payTo: SaasPayTo;
}

export const SAAS_SETTINGS_DEFAULTS: SaasSettings = {
  trialDays: 14,
  trialPlanCode: 'GROWTH',
  graceDays: 7,
  invoiceDaysBefore: 7,
  vatRate: 0,
  payTo: {},
};

/** What a gym's GymPin plan allows right now (cached briefly per gym). */
export interface GymPlanState {
  status: SaasStatus;
  /** SUSPENDED or CANCELLED: everything can be seen, nothing changed (except paying). */
  readOnly: boolean;
  plan: { id: string; code: string; name: string };
  features: SaasFeature[];
  limits: Record<SaasLimit, number | null>;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
}

const CACHE_MS = 30_000;
const SETTINGS_KEY = 'saas';

/** Max per plan for a limit. */
export function planLimits(p: Pick<SaasPlan, 'maxMembers' | 'maxBranches' | 'maxStaff' | 'messagesPerMonth'>): Record<SaasLimit, number | null> {
  return { members: p.maxMembers, branches: p.maxBranches, staff: p.maxStaff, messages: p.messagesPerMonth };
}

const LIMIT_WORDS: Record<SaasLimit, [string, string]> = {
  members: ['member', 'members'],
  branches: ['branch', 'branches'],
  staff: ['staff member', 'staff members'],
  messages: ['message this month', 'messages this month'],
};

/**
 * GymPin plans as they apply to one gym: features, limits, and whether the gym is read-only.
 * Platform-owned tables, so every query names the gym explicitly.
 */
@Injectable()
export class SaasService {
  private readonly cache = new Map<string, { at: number; state: GymPlanState | null }>();
  private settingsCache: { at: number; value: SaasSettings } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async settings(): Promise<SaasSettings> {
    if (this.settingsCache && Date.now() - this.settingsCache.at < CACHE_MS) return this.settingsCache.value;
    const row = await this.prisma.system.platformSetting.findUnique({ where: { key: SETTINGS_KEY } });
    const value = { ...SAAS_SETTINGS_DEFAULTS, ...((row?.value as Partial<SaasSettings> | null) ?? {}) };
    this.settingsCache = { at: Date.now(), value };
    return value;
  }

  async saveSettings(patch: Partial<SaasSettings>) {
    const value = { ...(await this.settings()), ...patch };
    await this.prisma.system.platformSetting.upsert({ where: { key: SETTINGS_KEY }, create: { key: SETTINGS_KEY, value: value as unknown as Prisma.InputJsonValue }, update: { value: value as unknown as Prisma.InputJsonValue } });
    this.settingsCache = null;
    return value;
  }

  invalidate(tenantId?: string) {
    if (tenantId) this.cache.delete(tenantId);
    else this.cache.clear();
  }

  /** null = the gym has no GymPin subscription (treated as everything allowed). */
  async state(tenantId: string): Promise<GymPlanState | null> {
    const hit = this.cache.get(tenantId);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.state;
    const sub = await this.prisma.system.tenantSaasSubscription.findUnique({ where: { tenantId }, include: { plan: true } });
    const state: GymPlanState | null = sub
      ? {
          status: sub.status as SaasStatus,
          readOnly: sub.status === 'SUSPENDED' || sub.status === 'CANCELLED',
          plan: { id: sub.plan.id, code: sub.plan.code, name: sub.plan.name },
          features: sub.plan.features as SaasFeature[],
          limits: planLimits(sub.plan),
          trialEndsAt: fromDbDate(sub.trialEndsAt),
          currentPeriodEnd: fromDbDate(sub.currentPeriodEnd),
        }
      : null;
    this.cache.set(tenantId, { at: Date.now(), state });
    return state;
  }

  async hasFeature(tenantId: string, feature: SaasFeature) {
    const s = await this.state(tenantId);
    return !s || s.features.includes(feature);
  }

  /** The cheapest active public plan that has the feature (for "upgrade to …"). */
  private async planWith(feature: SaasFeature) {
    const plans = await this.prisma.system.saasPlan.findMany({ where: { status: 'ACTIVE', isPublic: true }, orderBy: { monthlyPrice: 'asc' } });
    return plans.find((p) => p.features.includes(feature)) ?? null;
  }

  featureError(feature: SaasFeature, planName: string, upgrade: { code: string; name: string } | null) {
    return new AppError(
      'FEATURE_NOT_IN_PLAN',
      `${SAAS_FEATURE_LABELS[feature]} is not in your ${planName} plan${upgrade ? ` — upgrade to ${upgrade.name} to use it` : ''}`,
      HttpStatus.PAYMENT_REQUIRED,
      { feature, plan: planName, upgradeTo: upgrade?.code ?? null },
    );
  }

  async assertFeature(feature: SaasFeature, tenantId = currentTenant().id) {
    const s = await this.state(tenantId);
    if (!s || s.features.includes(feature)) return;
    const up = await this.planWith(feature);
    throw this.featureError(feature, s.plan.name, up && { code: up.code, name: up.name });
  }

  readOnlyError(status: SaasStatus) {
    return new AppError(
      'GYM_READ_ONLY',
      status === 'CANCELLED'
        ? 'Your GymPin subscription has ended — choose a plan to continue. Your data is safe.'
        : 'Your GymPin subscription is unpaid — pay the open invoice to continue. Your data is safe.',
      HttpStatus.PAYMENT_REQUIRED,
      { status },
    );
  }

  async assertWritable(tenantId = currentTenant().id) {
    const s = await this.state(tenantId);
    if (s?.readOnly) throw this.readOnlyError(s.status);
  }

  /** What the gym uses now, for each limit. */
  async usage(tenantId: string, timezone: string): Promise<Record<SaasLimit, number>> {
    const db = this.prisma.system;
    const monthStart = `${todayInTimezone(timezone).slice(0, 8)}01`;
    const [members, branches, staff, invites, messages] = await Promise.all([
      db.member.count({ where: { tenantId, archivedAt: null } }),
      db.branch.count({ where: { tenantId, status: 'ACTIVE' } }),
      db.staffMembership.count({ where: { tenantId, status: 'ACTIVE' } }),
      db.invitation.count({ where: { tenantId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } } }),
      db.outboundMessage.count({ where: { tenantId, status: { not: 'SKIPPED' }, createdAt: { gte: zonedDayStart(monthStart, timezone) } } }),
    ]);
    return { members, branches, staff: staff + invites, messages };
  }

  /** One limit's usage (cheaper than usage() for the checks on every create / send). */
  private async usageOf(tenantId: string, timezone: string, limit: SaasLimit) {
    const db = this.prisma.system;
    switch (limit) {
      case 'members':
        return db.member.count({ where: { tenantId, archivedAt: null } });
      case 'branches':
        return db.branch.count({ where: { tenantId, status: 'ACTIVE' } });
      case 'staff':
        return (await db.staffMembership.count({ where: { tenantId, status: 'ACTIVE' } })) + (await db.invitation.count({ where: { tenantId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } } }));
      case 'messages':
        return db.outboundMessage.count({ where: { tenantId, status: { not: 'SKIPPED' }, createdAt: { gte: zonedDayStart(`${todayInTimezone(timezone).slice(0, 8)}01`, timezone) } } });
    }
  }

  /** Refuses adding `n` more of something past the plan's limit (402 PLAN_LIMIT). */
  async assertCanAdd(limit: SaasLimit, n = 1) {
    const tenant = currentTenant();
    const s = await this.state(tenant.id);
    const max = s?.limits[limit];
    if (!s || max == null) return;
    const used = await this.usageOf(tenant.id, tenant.timezone, limit);
    if (used + n <= max) return;
    const [one, many] = LIMIT_WORDS[limit];
    throw new AppError(
      'PLAN_LIMIT',
      limit === 'messages'
        ? `Your ${s.plan.name} plan includes ${max} ${many} — upgrade to send more`
        : `Your ${s.plan.name} plan allows ${max} ${max === 1 ? one : many} (you have ${used}) — upgrade to add more`,
      HttpStatus.PAYMENT_REQUIRED,
      { limit, max, used, plan: s.plan.code },
    );
  }

  /** New gym: free trial on the trial plan (inside the registration transaction). */
  async startTrial(tx: Prisma.TransactionClient, tenantId: string, timezone: string) {
    const st = await this.settings();
    const plan =
      (await tx.saasPlan.findUnique({ where: { code: st.trialPlanCode } })) ??
      (await tx.saasPlan.findFirst({ where: { status: 'ACTIVE' }, orderBy: { sortOrder: 'asc' } }));
    if (!plan) return; // no plans configured: everything allowed
    const today = todayInTimezone(timezone);
    await tx.tenantSaasSubscription.create({
      data: { tenantId, planId: plan.id, status: 'TRIALING', trialEndsAt: toDbDate(addDays(today, Math.max(0, st.trialDays - 1))) },
    });
  }
}

/** Days from today until a date (negative = past). */
export function daysUntil(date: string | null, timezone: string) {
  return date ? diffDays(todayInTimezone(timezone), date) : null;
}
