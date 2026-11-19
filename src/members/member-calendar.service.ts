import { HttpStatus, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { addDays, dateInTimezone, diffDays, type CalendarDate, type memberCalendarQuerySchema, type MemberDayState } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppError, notFound } from '../common/errors';
import { currentTenant, gymToday } from '../common/request-context';
import { fromDbDate } from '../common/db-dates';
import { zonedDayStart } from '../common/tz';
import { presentSubscription } from './membership.util';

const MAX_DAYS = 400;
type Range = { start: CalendarDate; end: CalendarDate };

const covers = (r: Range, d: CalendarDate) => r.start <= d && d <= r.end;

/**
 * A member's days: which are covered (by which membership), frozen or not covered, and what
 * happened on each (visits, classes, payments). Works for a month grid or a year heatmap.
 */
@Injectable()
export class MemberCalendarService {
  constructor(private readonly prisma: PrismaService) {}

  async get(memberId: string, q: z.infer<typeof memberCalendarQuerySchema>) {
    const tenant = currentTenant();
    const tz = tenant.timezone;
    const today = gymToday();
    const from = q.from ?? `${today.slice(0, 8)}01`;
    const to = q.to ?? addDays(`${addMonthStart(from)}`, -1);
    if (diffDays(from, to) + 1 > MAX_DAYS)
      throw new AppError('RANGE_TOO_LONG', `At most ${MAX_DAYS} days at a time`, HttpStatus.BAD_REQUEST, { fieldErrors: { to: 'Too long' } });

    const m = await this.prisma.db.member.findUnique({ where: { id: memberId }, select: { id: true, fullName: true, registrationDate: true } });
    if (!m) throw notFound('Member');

    const gte = zonedDayStart(from, tz);
    const lt = zonedDayStart(addDays(to, 1), tz);
    const [subs, visits, bookings, payments] = await Promise.all([
      // All live memberships (not just the range): needed for "covered until" across queued renewals.
      this.prisma.db.subscription.findMany({
        where: { memberId, status: { not: 'CANCELLED' } },
        orderBy: [{ startDate: 'asc' }, { createdAt: 'asc' }],
        include: { freezes: { where: { status: { in: ['ACTIVE', 'ENDED'] } }, orderBy: { startDate: 'asc' } } },
      }),
      this.prisma.db.attendanceRecord.findMany({
        where: { memberId, voidedAt: null, checkedInAt: { gte, lt } },
        orderBy: { checkedInAt: 'asc' },
        include: { branch: { select: { name: true } } },
      }),
      this.prisma.db.classBooking.findMany({
        where: { memberId, status: { not: 'CANCELLED' }, session: { startsAt: { gte, lt } } },
        include: { session: { select: { startsAt: true, class: { select: { name: true, color: true } } } } },
      }),
      this.prisma.db.payment.findMany({
        where: { memberId, status: 'COMPLETED', paidAt: { gte, lt } },
        orderBy: { paidAt: 'asc' },
        select: { id: true, paidAt: true, amount: true, method: true, receiptNumber: true },
      }),
    ]);

    // Money per membership, as the member page shows it.
    const presented = subs.map((s) =>
      presentSubscription({ ...s, freezes: s.freezes.filter((f) => f.status === 'ACTIVE') } as Parameters<typeof presentSubscription>[0], today),
    );
    const ranges = subs.map((s) => ({
      id: s.id,
      start: fromDbDate(s.startDate)!,
      end: fromDbDate(s.endDate)!,
      suspendedFrom: s.status === 'SUSPENDED' ? (fromDbDate(s.suspendedAt) ?? fromDbDate(s.startDate)!) : null,
    }));
    const freezeRanges = subs.flatMap((s) =>
      s.freezes.map((f) => ({
        subscriptionId: s.id,
        start: fromDbDate(f.startDate)!,
        // An open freeze lasts until it is ended.
        end: fromDbDate(f.endDate) ?? (f.status === 'ACTIVE' ? '9999-12-31' : fromDbDate(f.startDate)!),
      })),
    );
    const owingIds = new Set(presented.filter((p) => p.balance > 0).map((p) => p.id));
    const registration = fromDbDate(m.registrationDate)!;

    const perDay = <T extends { date: CalendarDate }>(rows: T[]) => {
      const map = new Map<string, T[]>();
      for (const r of rows) map.set(r.date, [...(map.get(r.date) ?? []), r]);
      return map;
    };
    const visitRows = visits.map((v) => ({
      id: v.id,
      checkedInAt: v.checkedInAt,
      date: dateInTimezone(v.checkedInAt, tz),
      allowed: v.allowed,
      status: v.status,
      message: v.message,
      branchName: v.branch?.name ?? null,
      method: v.method,
    }));
    const classRows = bookings.map((b) => ({
      id: b.id,
      sessionId: b.sessionId,
      date: dateInTimezone(b.session.startsAt, tz),
      startsAt: b.session.startsAt,
      className: b.session.class.name,
      color: b.session.class.color,
      status: b.status,
    }));
    const paymentRows = payments.map((p) => ({
      id: p.id,
      date: dateInTimezone(p.paidAt, tz),
      paidAt: p.paidAt,
      amount: p.amount,
      method: p.method,
      receiptNumber: p.receiptNumber,
    }));
    const vByDay = perDay(visitRows);
    const cByDay = perDay(classRows);
    const pByDay = perDay(paymentRows);

    const stateOn = (d: CalendarDate): { state: MemberDayState; ids: string[] } => {
      const live = ranges.filter((r) => covers(r, d));
      if (!live.length) return { state: 'NONE', ids: [] };
      const frozen = live.every((r) => (r.suspendedFrom && d >= r.suspendedFrom) || freezeRanges.some((f) => f.subscriptionId === r.id && covers(f, d)));
      return { state: frozen ? 'FROZEN' : 'COVERED', ids: live.map((r) => r.id) };
    };

    const days = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const { state, ids } = stateOn(d);
      const v = vByDay.get(d) ?? [];
      days.push({
        date: d,
        state,
        membershipIds: ids,
        owing: ids.some((id) => owingIds.has(id)),
        visits: v.filter((x) => x.allowed).length,
        refused: v.filter((x) => !x.allowed).length,
        classes: (cByDay.get(d) ?? []).length,
        paid: (pByDay.get(d) ?? []).reduce((s, p) => s + p.amount, 0),
      });
    }

    // Covered without a gap from today (queued renewals count).
    let coveredUntil: CalendarDate | null = null;
    if (stateOn(today).state !== 'NONE') {
      coveredUntil = today;
      for (let guard = 0; guard < 50; guard++) {
        const next = addDays(coveredUntil, 1);
        const ends = ranges.filter((r) => covers(r, next) || covers(r, coveredUntil!)).map((r) => r.end);
        const furthest = ends.sort().at(-1);
        if (!furthest || furthest <= coveredUntil) break;
        coveredUntil = furthest;
      }
    }

    const inRange = presented.filter((p) => p.startDate <= to && p.endDate >= from);
    const colorOf = new Map(subs.map((s, i) => [s.id, i]));
    return {
      from,
      to,
      today,
      member: { id: m.id, fullName: m.fullName, registrationDate: registration },
      memberships: inRange.map((p) => ({
        id: p.id,
        colorIndex: colorOf.get(p.id)!,
        planName: p.planName,
        priceOptionName: p.priceOptionName,
        pricingKind: p.pricingKind,
        state: p.state,
        startDate: p.startDate,
        endDate: p.endDate,
        price: p.price,
        amountPaid: p.amountPaid,
        balance: p.balance,
        visitLimit: p.visitLimit,
        visitsUsed: p.visitsUsed,
        visitsLeft: p.visitsLeft,
      })),
      freezes: subs.flatMap((s) =>
        s.freezes
          .filter((f) => fromDbDate(f.startDate)! <= to && (!f.endDate || fromDbDate(f.endDate)! >= from))
          .map((f) => ({
            id: f.id,
            subscriptionId: s.id,
            startDate: fromDbDate(f.startDate)!,
            endDate: fromDbDate(f.endDate),
            reason: f.reason,
            status: f.status as 'ACTIVE' | 'ENDED',
          })),
      ),
      days,
      visits: visitRows,
      classes: classRows,
      payments: paymentRows,
      summary: {
        coveredDays: days.filter((d) => d.state === 'COVERED').length,
        frozenDays: days.filter((d) => d.state === 'FROZEN').length,
        uncoveredDays: days.filter((d) => d.state === 'NONE' && d.date >= registration && d.date <= today).length,
        visits: visitRows.filter((v) => v.allowed).length,
        visitDays: days.filter((d) => d.visits > 0).length,
        refused: visitRows.filter((v) => !v.allowed).length,
        paid: paymentRows.reduce((s, p) => s + p.amount, 0),
        coveredUntil,
        daysLeft: coveredUntil ? diffDays(today, coveredUntil) : null,
      },
    };
  }
}

/** First day of the month after the one `date` is in. */
function addMonthStart(date: CalendarDate): CalendarDate {
  const [y, m] = date.split('-').map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}
