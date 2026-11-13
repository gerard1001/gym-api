import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import {
  addDays,
  diffDays,
  PAYMENT_METHOD_LABELS,
  type CalendarDate,
  type PaymentMethod,
  type RevenueGrouping,
  type attendanceReportQuerySchema,
  type inactiveMembersQuerySchema,
  type profitReportQuerySchema,
  type retentionReportQuerySchema,
  type revenueReportQuerySchema,
} from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppError } from '../common/errors';
import { currentTenant, gymToday } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { SUBS_FOR_SUMMARY, summarize } from '../members/membership.util';
import { zonedDayStart } from '../common/tz';

/** Longest period per grouping, so a day-by-day report stays a sensible size. */
const MAX_DAYS: Record<RevenueGrouping, number> = { day: 366, month: 3660, branch: 3660, method: 3660, staff: 3660 };

/** SQL that buckets a payment (p) and a refund (r, joined to its payment p) by the grouping. Whitelisted, never user text. */
function bucketSql(groupBy: RevenueGrouping): { payment: Prisma.Sql; refund: Prisma.Sql; tz: boolean } {
  switch (groupBy) {
    case 'day':
      return { payment: Prisma.raw(`to_char(p."paidAt" AT TIME ZONE `), refund: Prisma.raw(`to_char(r."refundedAt" AT TIME ZONE `), tz: true };
    case 'month':
      return { payment: Prisma.raw(`to_char(p."paidAt" AT TIME ZONE `), refund: Prisma.raw(`to_char(r."refundedAt" AT TIME ZONE `), tz: true };
    case 'branch':
      return { payment: Prisma.raw(`COALESCE(p."branchId"::text, '')`), refund: Prisma.raw(`COALESCE(p."branchId"::text, '')`), tz: false };
    case 'method':
      // A refund counts against the method the money went back by.
      return { payment: Prisma.raw(`p.method::text`), refund: Prisma.raw(`r.method::text`), tz: false };
    case 'staff':
      // Payments by who recorded them; refunds by who handed the money back.
      return { payment: Prisma.raw(`p."recordedById"::text`), refund: Prisma.raw(`COALESCE(r."decidedById", r."requestedById")::text`), tz: false };
  }
}

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  private period(q: { from?: CalendarDate; to?: CalendarDate }, maxDays = 3660) {
    const today = gymToday();
    const to = q.to ?? today;
    const from = q.from ?? `${today.slice(0, 8)}01`;
    if (to < from) throw new AppError('VALIDATION_FAILED', '"to" must be on or after "from"', 400, { fieldErrors: { to: 'Before from' } });
    if (diffDays(from, to) + 1 > maxDays) {
      throw new AppError('VALIDATION_FAILED', `Choose at most ${maxDays} days for this report`, 400, { fieldErrors: { from: 'Period too long' } });
    }
    return { from, to, today };
  }

  /**
   * Money in and out over a period, grouped. Same rules as the dashboard: completed payments by
   * when they were paid, completed refunds by when the money went back (a refund in the period
   * counts even if its payment was earlier). Raw SQL for the grouping: explicit tenant filter.
   */
  async revenue(q: z.infer<typeof revenueReportQuerySchema>) {
    const tenant = currentTenant();
    const tz = tenant.timezone;
    const { from, to } = this.period(q, MAX_DAYS[q.groupBy]);
    const gte = zonedDayStart(from, tz);
    const lt = zonedDayStart(addDays(to, 1), tz);
    const fmt = q.groupBy === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM';
    const b = bucketSql(q.groupBy);
    const pKey = b.tz ? Prisma.sql`${b.payment}${tz}, ${fmt})` : b.payment;
    const rKey = b.tz ? Prisma.sql`${b.refund}${tz}, ${fmt})` : b.refund;
    const branch = q.branchId ? Prisma.sql`AND p."branchId" = ${q.branchId}::uuid` : Prisma.empty;

    const rows = await this.prisma.system.$queryRaw<{ key: string; received: bigint; refunded: bigint; payments: number; refunds: number }[]>(Prisma.sql`
      SELECT key, SUM(received)::bigint AS received, SUM(refunded)::bigint AS refunded, SUM(pc)::int AS payments, SUM(rc)::int AS refunds FROM (
        SELECT ${pKey} AS key, p.amount AS received, 0 AS refunded, 1 AS pc, 0 AS rc
        FROM payments p
        WHERE p."tenantId" = ${tenant.id}::uuid AND p.status = 'COMPLETED' AND p."paidAt" >= ${gte} AND p."paidAt" < ${lt} ${branch}
        UNION ALL
        SELECT ${rKey}, 0, r.amount, 0, 1
        FROM payment_refunds r JOIN payments p ON p.id = r."paymentId"
        WHERE r."tenantId" = ${tenant.id}::uuid AND r.status = 'COMPLETED' AND r."refundedAt" >= ${gte} AND r."refundedAt" < ${lt} ${branch}
      ) t GROUP BY key
    `);
    const found = new Map(rows.map((r) => [r.key, r]));
    const labels = await this.labels(q.groupBy, rows.map((r) => r.key));

    // Days / months are listed even when empty, so a chart has every point.
    let keys: string[];
    if (q.groupBy === 'day') {
      keys = [];
      for (let d = from; d <= to; d = addDays(d, 1)) keys.push(d);
    } else if (q.groupBy === 'month') {
      keys = [];
      for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = nextMonth(m)) keys.push(m);
    } else {
      keys = rows.map((r) => r.key);
    }
    const items = keys.map((key) => {
      const r = found.get(key);
      const received = Number(r?.received ?? 0);
      const refunded = Number(r?.refunded ?? 0);
      return { key: key || null, label: labels.get(key) ?? key, received, refunded, net: received - refunded, payments: r?.payments ?? 0, refunds: r?.refunds ?? 0 };
    });
    if (q.groupBy !== 'day' && q.groupBy !== 'month') items.sort((a, b) => b.net - a.net || a.label.localeCompare(b.label));
    const sum = (k: 'received' | 'refunded' | 'payments' | 'refunds') => items.reduce((s, i) => s + i[k], 0);
    return {
      from,
      to,
      currency: tenant.currency,
      groupBy: q.groupBy,
      branchId: q.branchId ?? null,
      totals: { received: sum('received'), refunded: sum('refunded'), net: sum('received') - sum('refunded'), payments: sum('payments'), refunds: sum('refunds') },
      items,
    };
  }

  /**
   * Profit = revenue − paid expenses over a period (cash basis: payments when paid, refunds when
   * given back, expenses when paid). groupBy month lists every month; branch shows both sides per
   * branch; category splits expenses only (revenue is in the totals).
   */
  async profit(q: z.infer<typeof profitReportQuerySchema>) {
    const tenant = currentTenant();
    const tz = tenant.timezone;
    const { from, to } = this.period(q);
    const gte = zonedDayStart(from, tz);
    const lt = zonedDayStart(addDays(to, 1), tz);
    const branch = q.branchId ? Prisma.sql`AND e."branchId" = ${q.branchId}::uuid` : Prisma.empty;
    const key =
      q.groupBy === 'month'
        ? Prisma.sql`to_char(e."paidAt" AT TIME ZONE ${tz}, 'YYYY-MM')`
        : q.groupBy === 'branch'
          ? Prisma.sql`COALESCE(e."branchId"::text, '')`
          : Prisma.sql`COALESCE(e."categoryId"::text, '')`;
    const [spent, revenue] = await Promise.all([
      this.prisma.system.$queryRaw<{ key: string; amount: bigint; count: number }[]>(Prisma.sql`
        SELECT ${key} AS key, SUM(e.amount)::bigint AS amount, COUNT(*)::int AS count
        FROM expenses e
        WHERE e."tenantId" = ${tenant.id}::uuid AND e.status = 'PAID' AND e."paidAt" >= ${gte} AND e."paidAt" < ${lt} ${branch}
        GROUP BY 1`),
      this.revenue({ from, to, groupBy: q.groupBy === 'category' ? 'month' : q.groupBy, branchId: q.branchId }),
    ]);
    const spentBy = new Map(spent.map((r) => [r.key, { amount: Number(r.amount), count: r.count }]));
    const expenseTotal = spent.reduce((t, r) => t + Number(r.amount), 0);
    let items: { key: string | null; label: string; revenue: number | null; expenses: number; profit: number | null }[];
    if (q.groupBy === 'category') {
      const ids = spent.map((r) => r.key).filter(Boolean);
      const cats = ids.length ? await this.prisma.db.expenseCategory.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
      const names = new Map(cats.map((c) => [c.id, c.name]));
      items = spent
        .map((r) => ({ key: r.key || null, label: r.key ? (names.get(r.key) ?? r.key) : 'No category', revenue: null, expenses: Number(r.amount), profit: null }))
        .sort((a, b) => b.expenses - a.expenses);
    } else {
      const keys = new Set([...revenue.items.map((i) => i.key ?? ''), ...spent.map((r) => r.key)]);
      const rev = new Map(revenue.items.map((i) => [i.key ?? '', i]));
      const labels = q.groupBy === 'branch' ? await this.labels('branch', [...keys]) : new Map<string, string>();
      items = [...keys].map((k) => {
        const r = rev.get(k)?.net ?? 0;
        const x = spentBy.get(k)?.amount ?? 0;
        return { key: k || null, label: q.groupBy === 'month' ? k : (labels.get(k) ?? rev.get(k)?.label ?? k), revenue: r, expenses: x, profit: r - x };
      });
      items.sort((a, b) => (q.groupBy === 'month' ? (a.label < b.label ? -1 : 1) : (b.profit ?? 0) - (a.profit ?? 0)));
    }
    return {
      from,
      to,
      currency: tenant.currency,
      groupBy: q.groupBy,
      branchId: q.branchId ?? null,
      totals: { revenue: revenue.totals.net, expenses: expenseTotal, profit: revenue.totals.net - expenseTotal },
      items,
    };
  }

  private async labels(groupBy: RevenueGrouping, keys: string[]): Promise<Map<string, string>> {
    if (groupBy === 'method') return new Map(keys.map((k) => [k, PAYMENT_METHOD_LABELS[k as PaymentMethod] ?? k]));
    if (groupBy === 'branch') {
      const ids = keys.filter(Boolean);
      const rows = ids.length ? await this.prisma.db.branch.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
      return new Map([['', 'No branch'], ...rows.map((r) => [r.id, r.name] as [string, string])]);
    }
    if (groupBy === 'staff') {
      const ids = keys.filter(Boolean);
      const rows = ids.length ? await this.prisma.system.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } }) : [];
      return new Map(rows.map((r) => [r.id, r.fullName]));
    }
    return new Map();
  }

  /**
   * Visits (allowed, not undone check-ins) over a period: per day, per hour and per weekday in the
   * gym's timezone, for "busiest hours" and daily charts. Raw SQL: explicit tenant filter.
   */
  async attendance(q: z.infer<typeof attendanceReportQuerySchema>) {
    const tenant = currentTenant();
    const tz = tenant.timezone;
    const { from, to } = this.period(q, 366);
    const gte = zonedDayStart(from, tz);
    const lt = zonedDayStart(addDays(to, 1), tz);
    const branch = q.branchId ? Prisma.sql`AND a."branchId" = ${q.branchId}::uuid` : Prisma.empty;
    const visits = Prisma.sql`
      FROM attendance_records a
      WHERE a."tenantId" = ${tenant.id}::uuid AND a.allowed AND a."voidedAt" IS NULL
        AND a."checkedInAt" >= ${gte} AND a."checkedInAt" < ${lt} ${branch}`;
    const [days, hours, weekdays, totals, refused, grid] = await Promise.all([
      this.prisma.system.$queryRaw<{ day: string; visits: number; members: number }[]>(Prisma.sql`
        SELECT to_char(a."checkedInAt" AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day, COUNT(*)::int AS visits, COUNT(DISTINCT a."memberId")::int AS members
        ${visits} GROUP BY 1`),
      this.prisma.system.$queryRaw<{ hour: number; visits: number }[]>(Prisma.sql`
        SELECT EXTRACT(HOUR FROM a."checkedInAt" AT TIME ZONE ${tz})::int AS hour, COUNT(*)::int AS visits ${visits} GROUP BY 1`),
      this.prisma.system.$queryRaw<{ dow: number; visits: number }[]>(Prisma.sql`
        SELECT EXTRACT(ISODOW FROM a."checkedInAt" AT TIME ZONE ${tz})::int AS dow, COUNT(*)::int AS visits ${visits} GROUP BY 1`),
      this.prisma.system.$queryRaw<{ visits: number; members: number }[]>(Prisma.sql`
        SELECT COUNT(*)::int AS visits, COUNT(DISTINCT a."memberId")::int AS members ${visits}`),
      this.prisma.db.attendanceRecord.count({
        where: { allowed: false, checkedInAt: { gte, lt }, ...(q.branchId ? { branchId: q.branchId } : {}) },
      }),
      this.prisma.system.$queryRaw<{ weekday: number; hour: number; visits: number }[]>(Prisma.sql`
        SELECT EXTRACT(ISODOW FROM a."checkedInAt" AT TIME ZONE ${tz})::int AS weekday,
               EXTRACT(HOUR FROM a."checkedInAt" AT TIME ZONE ${tz})::int AS hour, COUNT(*)::int AS visits
        ${visits} GROUP BY 1, 2 ORDER BY 1, 2`),
    ]);
    const dayMap = new Map(days.map((d) => [d.day, d]));
    const byDay: { date: CalendarDate; visits: number; members: number }[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) byDay.push({ date: d, visits: dayMap.get(d)?.visits ?? 0, members: dayMap.get(d)?.members ?? 0 });
    const hourMap = new Map(hours.map((h) => [h.hour, h.visits]));
    const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, visits: hourMap.get(hour) ?? 0 }));
    const dowMap = new Map(weekdays.map((w) => [w.dow, w.visits]));
    const byWeekday = WEEKDAY_NAMES.map((day, i) => ({ day, visits: dowMap.get(i + 1) ?? 0 }));
    const total = totals[0] ?? { visits: 0, members: 0 };
    const busiest = [...byHour].sort((a, b) => b.visits - a.visits)[0];
    return {
      from,
      to,
      branchId: q.branchId ?? null,
      totals: {
        visits: total.visits,
        /** Different members who came. */
        members: total.members,
        refused,
        averagePerDay: byDay.length ? Math.round((total.visits / byDay.length) * 10) / 10 : 0,
        /** Hour (0–23, gym time) with most visits; null with no visits. */
        busiestHour: busiest && busiest.visits ? busiest.hour : null,
      },
      byDay,
      byHour,
      byWeekday,
      heatmap: grid,
    };
  }

  /**
   * Members covered today (active or expiring soon; frozen ones left out) who have not been in for `days`
   * days, or never — the people to call before they quit. Longest absence first.
   */
  async inactiveMembers(q: z.infer<typeof inactiveMembersQuerySchema>) {
    const tenant = currentTenant();
    const today = gymToday();
    const t = toDbDate(today);
    const since = zonedDayStart(addDays(today, -q.days), tenant.timezone);
    const rows = await this.prisma.db.member.findMany({
      where: {
        archivedAt: null,
        mergedIntoId: null,
        // Day passes are single visits, not memberships to chase.
        subscriptions: { some: { status: 'ACTIVE', pricingKind: { not: 'DAY_PASS' }, startDate: { lte: t }, endDate: { gte: t } } },
        OR: [{ lastVisitAt: null }, { lastVisitAt: { lt: since } }],
      },
      include: { subscriptions: SUBS_FOR_SUMMARY },
      take: 1000,
    });
    const items = rows
      .map((m) => {
        const s = summarize(m.subscriptions, today, tenant.expiringSoonDays);
        return {
          member: { id: m.id, fullName: m.fullName, memberNumber: m.memberNumber, phone: m.phone },
          lastVisitAt: m.lastVisitAt,
          /** Whole days since the last visit; null = never came. */
          daysSinceVisit: m.lastVisitAt ? Math.floor((Date.now() - m.lastVisitAt.getTime()) / 86_400_000) : null,
          membership: { status: s.status, currentPlan: s.currentPlan, validUntil: s.validUntil, daysLeft: s.daysLeft },
        };
      })
      .filter((i) => i.membership.status === 'ACTIVE' || i.membership.status === 'EXPIRING_SOON')
      .sort((a, b) => (a.daysSinceVisit ?? Infinity) < (b.daysSinceVisit ?? Infinity) ? 1 : -1);
    return { days: q.days, total: items.length, items };
  }

  /**
   * Memberships that ended in the period and whether the member continued: on time (the next one
   * starts by the day after), within the grace days, later, not yet (still inside the grace days)
   * or lapsed. Day passes are left out; so are memberships that another one already covers past
   * their end (an overlap or stacked add-on, not an ending). Cancelled ones never count.
   */
  async retention(q: z.infer<typeof retentionReportQuerySchema>) {
    const tenant = currentTenant();
    const { from, to, today } = this.period(q);
    const ended = await this.prisma.db.subscription.findMany({
      where: {
        status: { not: 'CANCELLED' },
        pricingKind: { not: 'DAY_PASS' },
        endDate: { gte: toDbDate(from), lte: toDbDate(to) },
        ...(q.planId ? { planId: q.planId } : {}),
        member: { mergedIntoId: null },
      },
      include: { member: { select: { id: true, fullName: true, memberNumber: true, phone: true, archivedAt: true } } },
    });
    const memberIds = [...new Set(ended.map((s) => s.memberId))];
    const all = memberIds.length
      ? await this.prisma.db.subscription.findMany({
          where: { memberId: { in: memberIds }, status: { not: 'CANCELLED' } },
          select: { id: true, memberId: true, planName: true, pricingKind: true, startDate: true, endDate: true },
        })
      : [];
    const byMember = new Map<string, typeof all>();
    for (const s of all) byMember.set(s.memberId, [...(byMember.get(s.memberId) ?? []), s]);

    type Outcome = 'ON_TIME' | 'WITHIN_GRACE' | 'LATER' | 'PENDING' | 'LAPSED';
    const rows: { outcome: Outcome; sub: (typeof ended)[number]; endDate: CalendarDate; next: (typeof all)[number] | null; gapDays: number | null }[] = [];
    for (const sub of ended) {
      const end = fromDbDate(sub.endDate);
      const start = fromDbDate(sub.startDate);
      const others = (byMember.get(sub.memberId) ?? []).filter((o) => o.id !== sub.id);
      // Another one that started no later than this one runs past its end (an add-on ending inside
      // a longer membership): not an ending.
      const coveredBefore = others.some((o) => fromDbDate(o.startDate) <= start && fromDbDate(o.endDate) > end);
      if (coveredBefore) continue;
      const next =
        others
          .filter((o) => o.pricingKind !== 'DAY_PASS' && fromDbDate(o.endDate) > end && fromDbDate(o.startDate) > start)
          .sort((a, b) => (a.startDate < b.startDate ? -1 : 1))[0] ?? null;
      if (next) {
        const gapDays = Math.max(0, diffDays(end, fromDbDate(next.startDate)) - 1);
        rows.push({ outcome: gapDays === 0 ? 'ON_TIME' : gapDays <= q.graceDays ? 'WITHIN_GRACE' : 'LATER', sub, endDate: end, next, gapDays });
      } else {
        rows.push({ outcome: addDays(end, q.graceDays) >= today ? 'PENDING' : 'LAPSED', sub, endDate: end, next: null, gapDays: null });
      }
    }

    const count = (o: Outcome, list = rows) => list.filter((r) => r.outcome === o).length;
    const summary = (list: typeof rows) => {
      const decided = list.length - count('PENDING', list);
      const renewed = count('ON_TIME', list) + count('WITHIN_GRACE', list);
      return {
        ended: list.length,
        onTime: count('ON_TIME', list),
        withinGrace: count('WITHIN_GRACE', list),
        later: count('LATER', list),
        pending: count('PENDING', list),
        lapsed: count('LAPSED', list),
        /** Renewed (on time or within grace) out of those already decided; null when none are. */
        renewalRate: decided ? Math.round((renewed / decided) * 1000) / 10 : null,
      };
    };
    const plans = new Map<string, typeof rows>();
    for (const r of rows) plans.set(r.sub.planName, [...(plans.get(r.sub.planName) ?? []), r]);

    return {
      from,
      to,
      graceDays: q.graceDays,
      planId: q.planId ?? null,
      currency: tenant.currency,
      totals: summary(rows),
      byPlan: [...plans.entries()].map(([planName, list]) => ({ planName, ...summary(list) })).sort((a, b) => b.ended - a.ended),
      /** Members who have not come back: lapsed first, then pending; most recent end first (up to 200). */
      notRenewed: rows
        .filter((r) => r.outcome === 'LAPSED' || r.outcome === 'PENDING')
        .sort((a, b) => (a.outcome !== b.outcome ? (a.outcome === 'LAPSED' ? -1 : 1) : a.endDate < b.endDate ? 1 : -1))
        .slice(0, 200)
        .map((r) => ({
          member: r.sub.member,
          subscriptionId: r.sub.id,
          planName: r.sub.planName,
          endDate: r.endDate,
          outcome: r.outcome as 'LAPSED' | 'PENDING',
          daysSinceEnd: diffDays(r.endDate, today),
        })),
    };
  }
}

const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function nextMonth(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}
