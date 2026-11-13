import { Controller, Get, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { addDays, calendarDate, type CalendarDate } from '../shared';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { ctx, currentTenant, gymToday, hasPermission } from '../common/request-context';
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

    // Desk money (who owes, today's payments) needs payments.view; revenue figures need reports.view.
    const [ops, finance, equipment, tasks] = await Promise.all([
      hasPermission('payments.view') ? this.ops(today) : null,
      hasPermission('reports.view') ? this.finance(from, to, today) : null,
      hasPermission('equipment.report') ? this.equipment(today) : null,
      this.myTasks(today),
    ]);
    return { ...base, ops, finance, equipment, tasks };
  }

  /** Open tasks assigned to the signed-in staff member. */
  private async myTasks(today: CalendarDate) {
    const staffId = ctx().staffMembershipId;
    if (!staffId) return { open: 0, overdue: 0, dueToday: 0 };
    const mine = { assignedToId: staffId, status: { in: ['TODO' as const, 'IN_PROGRESS' as const, 'BLOCKED' as const] } };
    const [open, overdue, dueToday] = await Promise.all([
      this.prisma.db.task.count({ where: mine }),
      this.prisma.db.task.count({ where: { ...mine, dueDate: { lt: toDbDate(today) } } }),
      this.prisma.db.task.count({ where: { ...mine, dueDate: toDbDate(today) } }),
    ]);
    return { open, overdue, dueToday };
  }

  /** Machines out of order, and routine service due within 7 days or overdue. */
  private async equipment(today: CalendarDate) {
    const db = this.prisma.db;
    const [outOfOrder, serviceDue, openRepairs] = await Promise.all([
      db.equipment.count({ where: { status: 'OUT_OF_ORDER' } }),
      db.equipment.count({ where: { status: { not: 'RETIRED' }, nextServiceDue: { lte: toDbDate(addDays(today, 7)) } } }),
      db.equipmentMaintenance.count({ where: { status: 'OPEN', type: 'REPAIR' } }),
    ]);
    return { outOfOrder, serviceDue, openRepairs };
  }

  /** What the desk works from: who owes, refunds waiting, unpaid invoices, today's payments. */
  private async ops(today: CalendarDate) {
    const tenant = currentTenant();
    const tz = tenant.timezone;
    const db = this.prisma.db;
    const todayRange = { gte: zonedDayStart(today, tz), lt: zonedDayStart(addDays(today, 1), tz) };
    const unpaidInvoices = { status: { in: ['ISSUED', 'PARTIALLY_PAID'] as ('ISSUED' | 'PARTIALLY_PAID')[] } };
    const [openInvoices, overdueInvoices, pendingRefunds, balances, todayPayments, pendingClaims] = await Promise.all([
      db.invoice.aggregate({ where: unpaidInvoices, _sum: { total: true, amountPaid: true }, _count: { _all: true } }),
      db.invoice.aggregate({ where: { ...unpaidInvoices, dueDate: { lt: toDbDate(today) } }, _sum: { total: true, amountPaid: true }, _count: { _all: true } }),
      db.paymentRefund.aggregate({ where: { status: 'REQUESTED' }, _sum: { amount: true }, _count: { _all: true } }),
      memberBalances(db, tenant.id),
      db.payment.findMany({
        where: { paidAt: todayRange },
        orderBy: { paidAt: 'desc' },
        take: 6,
        include: { member: { select: { id: true, fullName: true, memberNumber: true } }, billingAccount: { select: { id: true, name: true } } },
      }),
      db.paymentClaim.aggregate({ where: { status: 'PENDING' }, _sum: { amount: true }, _count: { _all: true } }),
    ]);
    const invoiceSum = (a: typeof openInvoices) => ({ count: a._count._all, amount: (a._sum.total ?? 0) - (a._sum.amountPaid ?? 0) });
    const owing = [...balances].filter(([, b]) => b > 0);
    const outstanding = owing.reduce((s, [, b]) => s + b, 0);
    const topOwingIds = owing.sort((a, b) => b[1] - a[1]).slice(0, 10);
    const owingMembers = await db.member.findMany({
      where: { id: { in: topOwingIds.map(([id]) => id) } },
      select: { id: true, fullName: true, memberNumber: true, phone: true },
    });
    const owingById = new Map(owingMembers.map((m) => [m.id, m]));
    return {
      currency: tenant.currency,
      outstanding: { total: outstanding, members: owing.length },
      owing: topOwingIds.map(([id, balance]) => ({ ...owingById.get(id)!, balance })).filter((m) => m.id),
      refundRequests: { count: pendingRefunds._count._all, amount: pendingRefunds._sum.amount ?? 0 },
      /** Payments members sent from their page, waiting to be confirmed. */
      paymentsToConfirm: { count: pendingClaims._count._all, amount: pendingClaims._sum.amount ?? 0 },
      /** Issued, not fully paid (amount = what is still due), and those past their due date. */
      invoices: { open: invoiceSum(openInvoices), overdue: invoiceSum(overdueInvoices) },
      /** Latest payments taken today (gym timezone). */
      recentPayments: todayPayments.map((p) => ({
        id: p.id,
        receiptNumber: p.receiptNumber,
        amount: p.amount,
        method: p.method,
        status: p.status,
        paidAt: p.paidAt,
        member: p.member,
        billingAccount: p.billingAccount,
      })),
    };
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
    // Refunds count on the day the money went back.
    const refundsDone = { status: 'COMPLETED' as const, refundedAt: range };

    const [paid, byMethod, refunds, refundsByMethod, renewals, recentRenewals, distribution, spent] = await Promise.all([
      db.payment.aggregate({ where: completed, _sum: { amount: true } }),
      db.payment.groupBy({ by: ['method'], where: completed, _sum: { amount: true }, _count: { _all: true } }),
      db.paymentRefund.aggregate({ where: refundsDone, _sum: { amount: true } }),
      db.paymentRefund.groupBy({ by: ['method'], where: refundsDone, _sum: { amount: true } }),
      db.subscription.count({
        where: { kind: { in: ['RENEWAL', 'PLAN_CHANGE'] }, status: { not: 'CANCELLED' }, createdAt: range },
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
      // Expenses count when paid, like payments.
      db.expense.aggregate({ where: { status: 'PAID', paidAt: range }, _sum: { amount: true }, _count: { _all: true } }),
    ]);

    const received = paid._sum.amount ?? 0;
    const refunded = refunds._sum.amount ?? 0;
    const methods = new Map<string, { method: string; amount: number; count: number }>();
    for (const row of byMethod) methods.set(row.method, { method: row.method, amount: row._sum.amount ?? 0, count: row._count._all });
    for (const row of refundsByMethod) {
      const m = methods.get(row.method) ?? { method: row.method, amount: 0, count: 0 };
      m.amount -= row._sum.amount ?? 0;
      methods.set(row.method, m);
    }
    // Monthly revenue for the last 6 months, bucketed in the gym's timezone. Explicit tenant filter (raw SQL).
    const sixMonthsAgo = zonedDayStart(`${addMonthsStart(today, -5)}`, tz);
    const monthly = await this.prisma.system.$queryRaw<{ month: string; net: bigint }[]>(Prisma.sql`
      SELECT month, SUM(amount)::bigint AS net FROM (
        SELECT to_char(date_trunc('month', "paidAt" AT TIME ZONE ${tz}), 'YYYY-MM') AS month, amount
        FROM payments WHERE "tenantId" = ${tenant.id}::uuid AND status = 'COMPLETED' AND "paidAt" >= ${sixMonthsAgo}
        UNION ALL
        SELECT to_char(date_trunc('month', "refundedAt" AT TIME ZONE ${tz}), 'YYYY-MM'), -amount
        FROM payment_refunds WHERE "tenantId" = ${tenant.id}::uuid AND status = 'COMPLETED' AND "refundedAt" >= ${sixMonthsAgo}
      ) t GROUP BY 1 ORDER BY 1
    `);
    // Money in the period by what it paid for: allocations of the period's payments, minus refunds
    // taken off memberships in the period. The rest (credit, refunds from credit) is "not linked".
    const byPlan = await this.prisma.system.$queryRaw<{ planName: string; net: bigint }[]>(Prisma.sql`
      SELECT "planName", SUM(amount)::bigint AS net FROM (
        SELECT s."planName", a.amount
        FROM payment_allocations a JOIN payments p ON p.id = a."paymentId" JOIN subscriptions s ON s.id = a."subscriptionId"
        WHERE a."tenantId" = ${tenant.id}::uuid AND p.status = 'COMPLETED' AND p."paidAt" >= ${range.gte} AND p."paidAt" < ${range.lt}
        UNION ALL
        SELECT s."planName", -x.amount
        FROM payment_refund_allocations x JOIN payment_refunds r ON r.id = x."refundId"
          JOIN payment_allocations a ON a.id = x."paymentAllocationId" JOIN subscriptions s ON s.id = a."subscriptionId"
        WHERE x."tenantId" = ${tenant.id}::uuid AND r.status = 'COMPLETED' AND r."refundedAt" >= ${range.gte} AND r."refundedAt" < ${range.lt}
      ) t GROUP BY 1
    `);
    const linked = byPlan.reduce((sum, r) => sum + Number(r.net), 0);
    const revenueByPlan = [
      ...byPlan.map((r) => ({ planName: r.planName as string | null, net: Number(r.net) })),
      ...(received - refunded - linked !== 0 ? [{ planName: null, net: received - refunded - linked }] : []),
    ].sort((a, b) => b.net - a.net);
    const months: { month: string; net: number }[] = [];
    for (let i = -5; i <= 0; i++) {
      const m = addMonthsStart(today, i).slice(0, 7);
      months.push({ month: m, net: Number(monthly.find((r) => r.month === m)?.net ?? 0) });
    }

    return {
      currency: tenant.currency,
      revenue: { received, refunded, net: received - refunded },
      /** Paid expenses in the period, and revenue net − expenses. */
      expenses: { paid: spent._sum.amount ?? 0, count: spent._count._all },
      profit: received - refunded - (spent._sum.amount ?? 0),
      renewals,
      paymentMethods: [...methods.values()].sort((a, b) => b.amount - a.amount),
      revenueByMonth: months,
      revenueByPlan: revenueByPlan.map((r) => ({ planName: r.planName ?? 'Credit (not linked to a membership)', net: r.net })),
      planDistribution: distribution.map((d) => ({ planName: d.planName, count: d._count._all })).sort((a, b) => b.count - a.count),
      recentRenewals: recentRenewals.map((s) => ({ id: s.id, kind: s.kind, planName: s.planName, createdAt: s.createdAt, member: s.member })),
    };
  }
}

function addMonthsStart(today: CalendarDate, months: number): CalendarDate {
  const [y, m] = today.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + months, 1));
  return d.toISOString().slice(0, 10);
}
