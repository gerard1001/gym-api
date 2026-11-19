import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma, SaasPlan } from '@prisma/client';
import { addDays, diffDays, SAAS_AREA_LABELS, SAAS_AREAS, SAAS_DEFAULT_RESTRICTIONS, SAAS_FEATURE_LABELS, SAAS_FEATURES, type SaasArea, type SaasFreeAccess, type SaasRestrictions, todayInTimezone, type SaasFeature, type GymPlanSummary, type SaasBillingMode, type SaasLimit, type SaasPayTo, type SaasStatus } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppError } from '../common/errors';
import { currentTenant } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { zonedDayStart } from '../common/tz';

export interface SaasSettings {
  /** OFF until GymPin starts charging (set with PUT /admin/saas/mode). */
  mode: SaasBillingMode;
  trialDays: number;
  trialPlanCode: string;
  graceDays: number;
  invoiceDaysBefore: number;
  vatRate: number;
  payTo: SaasPayTo;
  /** Areas paused per status (gyms that have not paid). */
  restrictions: SaasRestrictions;
  /** Days after the due date before an unpaid gym is ended (data kept; 0 = never). */
  autoEndAfterDays: number;
}

export const SAAS_SETTINGS_DEFAULTS: SaasSettings = {
  mode: 'OFF',
  trialDays: 14,
  trialPlanCode: 'GROWTH',
  graceDays: 7,
  invoiceDaysBefore: 7,
  vatRate: 0,
  payTo: {},
  restrictions: SAAS_DEFAULT_RESTRICTIONS,
  autoEndAfterDays: 60,
};

/** Areas paused for a status under these settings. */
export function pausedAreas(st: Pick<SaasSettings, 'restrictions'>, status: SaasStatus): SaasArea[] {
  return status === 'PAST_DUE' || status === 'SUSPENDED' || status === 'CANCELLED' ? (st.restrictions[status] ?? []) : [];
}

/** What a gym's GymPin plan allows right now (cached briefly per gym). */
export interface GymPlanState {
  status: SaasStatus;
  /** Areas paused for this gym now (not paid); seeing data is never blocked. */
  paused: SaasArea[];
  /** Every area paused: only seeing data and paying GymPin. */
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
    const saved = (row?.value as Partial<SaasSettings> | null) ?? {};
    const value = { ...SAAS_SETTINGS_DEFAULTS, ...saved, restrictions: { ...SAAS_DEFAULT_RESTRICTIONS, ...(saved.restrictions ?? {}) } };
    this.settingsCache = { at: Date.now(), value };
    return value;
  }

  async saveSettings(patch: Partial<SaasSettings>) {
    const current = await this.settings();
    const value = { ...current, ...patch, restrictions: { ...current.restrictions, ...(patch.restrictions ?? {}) } };
    await this.prisma.system.platformSetting.upsert({ where: { key: SETTINGS_KEY }, create: { key: SETTINGS_KEY, value: value as unknown as Prisma.InputJsonValue }, update: { value: value as unknown as Prisma.InputJsonValue } });
    this.settingsCache = null;
    // Restrictions / mode apply to every gym right away.
    this.cache.clear();
    return value;
  }

  invalidate(tenantId?: string) {
    if (tenantId) this.cache.delete(tenantId);
    else this.cache.clear();
  }

  /**
   * What is enforced for the gym. null = nothing limited: billing not ON yet, a free-forever
   * (founding) gym, or no GymPin subscription.
   */
  async state(tenantId: string): Promise<GymPlanState | null> {
    const hit = this.cache.get(tenantId);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.state;
    const st = await this.settings();
    const mode = st.mode;
    const sub = mode === 'ON' ? await this.prisma.system.tenantSaasSubscription.findUnique({ where: { tenantId }, include: { plan: true } }) : null;
    const state: GymPlanState | null = sub && !sub.freeForever
      ? {
          status: sub.status as SaasStatus,
          paused: pausedAreas(st, sub.status as SaasStatus),
          readOnly: pausedAreas(st, sub.status as SaasStatus).length === SAAS_AREAS.length,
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

  pausedError(status: SaasStatus, area: SaasArea) {
    return new AppError(
      'GYM_RESTRICTED',
      status === 'CANCELLED'
        ? `${SAAS_AREA_LABELS[area]} is paused: your GymPin subscription has ended — choose a plan to continue. Your data is safe.`
        : `${SAAS_AREA_LABELS[area]} is paused until the GymPin invoice is paid. Your data is safe.`,
      HttpStatus.PAYMENT_REQUIRED,
      { status, area },
    );
  }

  /** Is this area paused for the gym (not paid)? */
  async isPaused(area: SaasArea, tenantId = currentTenant().id) {
    return !!(await this.state(tenantId))?.paused.includes(area);
  }

  /** 402 GYM_RESTRICTED when the area is paused for the gym. */
  async assertAllowed(area: SaasArea, tenantId = currentTenant().id) {
    const s = await this.state(tenantId);
    if (s?.paused.includes(area)) throw this.pausedError(s.status, area);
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
        return db.outboundMessage.count({
          where: {
            tenantId,
            status: { not: 'SKIPPED' },
            channel: { not: 'PUSH' },
            createdAt: { gte: zonedDayStart(`${todayInTimezone(timezone).slice(0, 8)}01`, timezone) },
          },
        });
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

  /**
   * For /auth/me banners. null when billing is OFF (show nothing about plans). PREVIEW and
   * free-forever gyms get freeAccess and nothing limited.
   */
  async summary(tenantId: string, timezone: string): Promise<GymPlanSummary | null> {
    const st = await this.settings();
    if (st.mode === 'OFF') return null;
    const sub = await this.prisma.system.tenantSaasSubscription.findUnique({ where: { tenantId }, include: { plan: true } });
    if (!sub) return null;
    const plan = { code: sub.plan.code, name: sub.plan.name };
    const freeAccess: SaasFreeAccess | null = st.mode === 'PREVIEW' ? 'EARLY_ACCESS' : sub.freeForever ? 'FOUNDING_GYM' : null;
    if (freeAccess) {
      return {
        billing: st.mode,
        freeAccess,
        status: 'ACTIVE' as SaasStatus,
        paused: [],
        readOnly: false,
        plan,
        features: [...SAAS_FEATURES] as SaasFeature[],
        limits: { members: null, branches: null, staff: null, messages: null } as Record<SaasLimit, number | null>,
        trialEndsAt: null,
        trialDaysLeft: null,
        amountDue: 0,
        dueOn: null,
        discountPercent: sub.discountPercent,
      };
    }
    const due = await this.prisma.system.saasInvoice.aggregate({ where: { tenantId, status: 'OPEN' }, _sum: { total: true, amountPaid: true }, _min: { dueOn: true } });
    const trialEndsAt = fromDbDate(sub.trialEndsAt);
    return {
      billing: st.mode,
      freeAccess,
      status: sub.status as SaasStatus,
      paused: pausedAreas(st, sub.status as SaasStatus),
      readOnly: pausedAreas(st, sub.status as SaasStatus).length === SAAS_AREAS.length,
      plan,
      features: sub.plan.features as SaasFeature[],
      limits: planLimits(sub.plan),
      trialEndsAt,
      trialDaysLeft: sub.status === 'TRIALING' && trialEndsAt ? Math.max(0, diffDays(todayInTimezone(timezone), trialEndsAt) + 1) : null,
      amountDue: (due._sum.total ?? 0) - (due._sum.amountPaid ?? 0),
      dueOn: due._min.dueOn ? fromDbDate(due._min.dueOn) : null,
      discountPercent: sub.discountPercent,
    };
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
