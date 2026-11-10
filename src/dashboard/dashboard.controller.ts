import { Controller, Get, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { addDays, calendarDate, type CalendarDate } from '../shared';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { currentTenant, gymToday, hasPermission } from '../common/request-context';
import { toDbDate } from '../common/db-dates';
import { zonedDayStart } from '../common/tz';
import { memberBalances, membershipStatusWhere, SUBS_FOR_SUMMARY, summarize } from '../members/membership.util';
import { promotionState } from '../discounts/promotions.service';
import { fromDbDate } from '../common/db-dates';

const querySchema = z.object({ from: calendarDate.optional(), to: calendarDate.optional() });

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @RequirePermissions('members.view')
  async get(@Query(new ZodPipe(querySchema)) q: z.infer<typeof querySchema>) {
    const tenant = currentTenant();
    const today = gymToday();
    const monthStart = `${today.slice(0, 8)}01`;
    const from = q.from ?? monthStart;
    const to = q.to ?? today;
    const db = this.prisma.db;
    const N = tenant.expiringSoonDays;
    const notArchived = { archivedAt: null };
    const withSubs = { subscriptions: SUBS_FOR_SUMMARY };

    const [total, active, expiring, expired, newThisPeriod] = await Promise.all([
      db.member.count({ where: notArchived }),
      db.member.count({ where: { ...notArchived, ...membershipStatusWhere('active', today, N) } }),
      db.member.count({ where: { ...notArchived, ...membershipStatusWhere('expiring', today, N) } }),
      db.member.count({ where: { ...notArchived, ...membershipStatusWhere('expired', today, N) } }),
      db.member.count({ where: { ...notArchived, registrationDate: { gte: toDbDate(from), lte: toDbDate(to) } } }),
    ]);

    // ---- Alerts (operational: always shown to staff who can see members) ----
    const [expiringMembers, recentlyExpired, recentMembers] = await Promise.all([
      db.member.findMany({ where: { ...notArchived, ...membershipStatusWhere('expiring', today, N) }, include: withSubs, take: 50 }),
      db.member.findMany({
        where: {
          ...notArchived,
          ...membershipStatusWhere('expired', today, N),
          subscriptions: { some: { status: { not: 'CANCELLED' }, endDate: { gte: toDbDate(addDays(today, -30)), lt: toDbDate(today) } } },
        },
        include: withSubs,
        take: 50,
      }),
      db.member.findMany({ where: notArchived, orderBy: { createdAt: 'desc' }, take: 6, include: withSubs }),
    ]);
    const brief = (m: (typeof recentMembers)[number]) => ({
      id: m.id,
      memberNumber: m.memberNumber,
      fullName: m.fullName,
      phone: m.phone,
      createdAt: m.createdAt,
      membership: summarize(m.subscriptions, today, N),
    });
    const byValidUntil = (a: ReturnType<typeof brief>, b: ReturnType<typeof brief>) =>
      (a.membership.validUntil ?? '').localeCompare(b.membership.validUntil ?? '');

    const base = {
      today,
      period: { from, to },
      counts: { total, active, expiring, expired, newThisPeriod },
      alerts: {
        expiring: expiringMembers.map(brief).sort(byValidUntil).slice(0, 10),
        expiringTotal: expiring,
        recentlyExpired: recentlyExpired.map(brief).sort(byValidUntil).reverse().slice(0, 10),
      },
      recentMembers: recentMembers.map(brief),
      promotions: await this.activePromotions(today),
      setup: await this.setup(),
    };

    if (!hasPermission('reports.view')) return { ...base, finance: null };
    return { ...base, finance: await this.finance(from, to, today) };
  }

  /** Promotions running today; endsSoon when they finish within 3 days. */
  private async activePromotions(today: CalendarDate) {
    const rows = await this.prisma.db.promotion.findMany({ where: { status: 'ACTIVE' }, orderBy: { validUntil: { sort: 'asc', nulls: 'last' } } });
    const soon = addDays(today, 3);
    return rows
      .filter((p) => promotionState(p, today) === 'ACTIVE')
      .map((p) => ({
        id: p.id,
        name: p.name,
        code: p.code,
        validUntil: fromDbDate(p.validUntil),
        usageCount: p.usageCount,
        usageLimit: p.usageLimit,
        endsSoon: !!p.validUntil && fromDbDate(p.validUntil)! <= soon,
      }));
  }

  private async setup() {
    const tenant = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: currentTenant().id } });
    const [plans, staff, members] = await Promise.all([
      this.prisma.db.membershipPlan.count(),
      this.prisma.db.staffMembership.count(),
      this.prisma.db.member.count(),
    ]);
    return { hasPlans: plans > 0, hasLogo: !!tenant.logoPath, hasStaff: staff > 1, hasMembers: members > 0 };
  }

  private async finance(from: CalendarDate, to: CalendarDate, today: CalendarDate) {
    const tenant = currentTenant();
    const tz = tenant.timezone;
    const db = this.prisma.db;
    const range = { gte: zonedDayStart(from, tz), lt: zonedDayStart(addDays(to, 1), tz) };
    const completed = { status: 'COMPLETED' as const, paidAt: range };

    const [byType, byMethod, renewals, balances, recentPayments, recentRenewals, distribution] = await Promise.all([
      db.payment.groupBy({ by: ['type'], where: completed, _sum: { amount: true } }),
      db.payment.groupBy({ by: ['method', 'type'], where: completed, _sum: { amount: true }, _count: { _all: true } }),
      db.subscription.count({
        where: { kind: { in: ['RENEWAL', 'PLAN_CHANGE'] }, status: { not: 'CANCELLED' }, createdAt: range },
      }),
      memberBalances(db, tenant.id),
      db.payment.findMany({
        orderBy: { createdAt: 'desc' },
        take: 6,
        include: { member: { select: { id: true, fullName: true, memberNumber: true } } },
      }),
      db.subscription.findMany({
        where: { kind: { in: ['RENEWAL', 'PLAN_CHANGE'] } },
        orderBy: { createdAt: 'desc' },
        take: 6,
        include: { member: { select: { id: true, fullName: true, memberNumber: true } } },
      }),
      db.subscription.groupBy({
        by: ['planName'],
        where: { status: 'ACTIVE', startDate: { lte: toDbDate(today) }, endDate: { gte: toDbDate(today) }, member: { archivedAt: null } },
        _count: { _all: true },
      }),
    ]);

    const received = byType.find((t) => t.type === 'PAYMENT')?._sum.amount ?? 0;
    const refunded = byType.find((t) => t.type === 'REFUND')?._sum.amount ?? 0;
    const methods = new Map<string, { method: string; amount: number; count: number }>();
    for (const row of byMethod) {
      const m = methods.get(row.method) ?? { method: row.method, amount: 0, count: 0 };
      m.amount += (row.type === 'PAYMENT' ? 1 : -1) * (row._sum.amount ?? 0);
      if (row.type === 'PAYMENT') m.count += row._count._all;
      methods.set(row.method, m);
    }
    const owing = [...balances].filter(([, b]) => b > 0);
    const outstanding = owing.reduce((s, [, b]) => s + b, 0);
    const topOwingIds = owing.sort((a, b) => b[1] - a[1]).slice(0, 10);
    const owingMembers = await db.member.findMany({
      where: { id: { in: topOwingIds.map(([id]) => id) } },
      select: { id: true, fullName: true, memberNumber: true, phone: true },
    });
    const owingById = new Map(owingMembers.map((m) => [m.id, m]));

    // Monthly revenue for the last 6 months, bucketed in the gym's timezone. Explicit tenant filter (raw SQL).
    const sixMonthsAgo = zonedDayStart(`${addMonthsStart(today, -5)}`, tz);
    const monthly = await this.prisma.system.$queryRaw<{ month: string; net: bigint }[]>(Prisma.sql`
      SELECT to_char(date_trunc('month', "paidAt" AT TIME ZONE ${tz}), 'YYYY-MM') AS month,
             SUM(CASE WHEN type = 'PAYMENT' THEN amount ELSE -amount END)::bigint AS net
      FROM payments
      WHERE "tenantId" = ${tenant.id}::uuid AND status = 'COMPLETED' AND "paidAt" >= ${sixMonthsAgo}
      GROUP BY 1 ORDER BY 1
    `);
    const revenueByPlan = await this.prisma.system.$queryRaw<{ planName: string | null; net: bigint }[]>(Prisma.sql`
      SELECT s."planName" AS "planName", SUM(CASE WHEN p.type = 'PAYMENT' THEN p.amount ELSE -p.amount END)::bigint AS net
      FROM payments p LEFT JOIN subscriptions s ON s.id = p."subscriptionId"
      WHERE p."tenantId" = ${tenant.id}::uuid AND p.status = 'COMPLETED' AND p."paidAt" >= ${range.gte} AND p."paidAt" < ${range.lt}
      GROUP BY 1 ORDER BY 2 DESC
    `);
    const months: { month: string; net: number }[] = [];
    for (let i = -5; i <= 0; i++) {
      const m = addMonthsStart(today, i).slice(0, 7);
      months.push({ month: m, net: Number(monthly.find((r) => r.month === m)?.net ?? 0) });
    }

    return {
      currency: tenant.currency,
      revenue: { received, refunded, net: received - refunded },
      renewals,
      outstanding: { total: outstanding, members: owing.length },
      owing: topOwingIds.map(([id, balance]) => ({ ...owingById.get(id)!, balance })).filter((m) => m.id),
      paymentMethods: [...methods.values()].sort((a, b) => b.amount - a.amount),
      revenueByMonth: months,
      revenueByPlan: revenueByPlan.map((r) => ({ planName: r.planName ?? 'Not linked to a membership', net: Number(r.net) })),
      planDistribution: distribution.map((d) => ({ planName: d.planName, count: d._count._all })).sort((a, b) => b.count - a.count),
      recentPayments: recentPayments.map((p) => ({
        id: p.id,
        receiptNumber: p.receiptNumber,
        type: p.type,
        amount: p.amount,
        method: p.method,
        status: p.status,
        paidAt: p.paidAt,
        member: p.member,
      })),
      recentRenewals: recentRenewals.map((s) => ({ id: s.id, kind: s.kind, planName: s.planName, createdAt: s.createdAt, member: s.member })),
    };
  }
}

function addMonthsStart(today: CalendarDate, months: number): CalendarDate {
  const [y, m] = today.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + months, 1));
  return d.toISOString().slice(0, 10);
}
