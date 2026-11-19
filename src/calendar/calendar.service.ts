import { HttpStatus, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { addDays, diffDays, type attendanceNowQuerySchema, type CalendarDate, type renewalsCalendarQuerySchema } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppError } from '../common/errors';
import { gymToday, hasPermission } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';

const MAX_RENEWAL_DAYS = 92;

/** Gym-wide displays: who is due for renewal when, and who is in the gym right now. */
@Injectable()
export class CalendarService {
  constructor(private readonly prisma: PrismaService) {}

  async renewals(q: z.infer<typeof renewalsCalendarQuerySchema>) {
    const today = gymToday();
    const from = q.from ?? today;
    const to = q.to ?? addDays(from, 29);
    if (diffDays(from, to) + 1 > MAX_RENEWAL_DAYS)
      throw new AppError('RANGE_TOO_LONG', `At most ${MAX_RENEWAL_DAYS} days at a time`, HttpStatus.BAD_REQUEST, { fieldErrors: { to: 'Too long' } });
    const money = hasPermission('payments.view');

    const ending = await this.prisma.db.subscription.findMany({
      where: {
        status: { not: 'CANCELLED' },
        endDate: { gte: toDbDate(from), lte: toDbDate(to) },
        member: { archivedAt: null, mergedIntoId: null },
        ...(q.branchId ? { OR: [{ branchId: q.branchId }, { member: { branchId: q.branchId } }] } : {}),
      },
      orderBy: [{ endDate: 'asc' }, { createdAt: 'asc' }],
      include: { member: { select: { id: true, fullName: true, memberNumber: true, phone: true } } },
    });
    // Renewed = the member already has coverage after this membership ends.
    const latest = ending.length
      ? await this.prisma.db.subscription.groupBy({
          by: ['memberId'],
          where: { memberId: { in: [...new Set(ending.map((s) => s.memberId))] }, status: { not: 'CANCELLED' } },
          _max: { endDate: true },
        })
      : [];
    const lastEnd = new Map(latest.map((l) => [l.memberId, fromDbDate(l._max.endDate)]));

    const items = ending.map((s) => {
      const endDate = fromDbDate(s.endDate)!;
      return {
        subscriptionId: s.id,
        endDate,
        member: { id: s.member.id, fullName: s.member.fullName, memberNumber: s.member.memberNumber, phone: s.member.phone },
        planName: s.planName,
        price: money ? s.price : null,
        renewed: (lastEnd.get(s.memberId) ?? endDate) > endDate,
        balance: money ? Math.max(0, s.price - s.amountPaid) : null,
      };
    });

    const days: { date: CalendarDate; ending: number; renewed: number; notRenewed: number; expectedAmount: number | null }[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const on = items.filter((i) => i.endDate === d);
      const open = on.filter((i) => !i.renewed);
      days.push({
        date: d,
        ending: on.length,
        renewed: on.length - open.length,
        notRenewed: open.length,
        expectedAmount: money ? open.reduce((s, i) => s + (i.price ?? 0), 0) : null,
      });
    }
    const notRenewed = items.filter((i) => !i.renewed);
    return {
      from,
      to,
      days,
      items,
      totals: {
        ending: items.length,
        renewed: items.length - notRenewed.length,
        notRenewed: notRenewed.length,
        /** What renewing everyone not yet renewed at their current price would bring. */
        expectedAmount: money ? notRenewed.reduce((s, i) => s + (i.price ?? 0), 0) : null,
      },
    };
  }

  async now(q: z.infer<typeof attendanceNowQuerySchema>) {
    const since = new Date(Date.now() - q.hours * 3_600_000);
    const rows = await this.prisma.db.attendanceRecord.findMany({
      where: { allowed: true, voidedAt: null, checkedOutAt: null, checkedInAt: { gte: since }, ...(q.branchId ? { branchId: q.branchId } : {}) },
      orderBy: { checkedInAt: 'desc' },
      include: { member: { select: { id: true, fullName: true, memberNumber: true, photoPath: true } }, branch: { select: { id: true, name: true } } },
    });
    // One line per member (their latest check-in).
    const seen = new Set<string>();
    const latest = rows.filter((r) => (seen.has(r.memberId) ? false : (seen.add(r.memberId), true)));
    const byBranch = new Map<string | null, { branchId: string | null; branchName: string | null; count: number }>();
    for (const r of latest) {
      const k = r.branch?.id ?? null;
      const e = byBranch.get(k) ?? { branchId: k, branchName: r.branch?.name ?? null, count: 0 };
      e.count++;
      byBranch.set(k, e);
    }
    return {
      hours: q.hours,
      total: latest.length,
      byBranch: [...byBranch.values()].sort((a, b) => b.count - a.count),
      items: latest.map((r) => ({
        attendanceId: r.id,
        member: {
          id: r.member.id,
          fullName: r.member.fullName,
          memberNumber: r.member.memberNumber,
          photoUrl: r.member.photoPath ? `/api/files/${r.member.photoPath}` : null,
        },
        checkedInAt: r.checkedInAt,
        minutesIn: Math.max(0, Math.round((Date.now() - r.checkedInAt.getTime()) / 60_000)),
        branchName: r.branch?.name ?? null,
        status: r.status,
      })),
    };
  }
}
