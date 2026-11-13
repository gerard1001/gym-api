import { HttpStatus, Injectable } from '@nestjs/common';
import type { MemberFreeze } from '@prisma/client';
import type { z } from 'zod';
import { addDays, diffDays, type CalendarDate, type createFreezeSchema, type endFreezeSchema, type unfreezeDaysSchema } from '../shared';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { ACTIVE_FREEZES, freezeOn, presentFreeze, presentSubscription } from '../members/membership.util';
import { SubscriptionsService } from './subscriptions.service';

const MAX_FREEZE_DAYS = 365;
const MAX_BACKDATE_DAYS = 60;

/** Inclusive number of frozen days, or 0 for an open-ended freeze. */
const frozenDays = (start: CalendarDate, end: CalendarDate | null) => (end ? diffDays(start, end) + 1 : 0);

/**
 * Freezes pause a membership (travel, injury). The subscription's end date moves out by the number
 * of frozen days, so the member does not lose paid time:
 *  - with an end date: the end date moves out immediately;
 *  - open-ended: it moves out when the freeze is ended (member returns).
 * A freeze is "current" on days between its start and end; membership status shows FROZEN then.
 */
@Injectable()
export class FreezesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly subs: SubscriptionsService,
  ) {}

  async list(subscriptionId: string) {
    await this.subs.load(subscriptionId);
    const rows = await this.prisma.db.memberFreeze.findMany({ where: { subscriptionId }, orderBy: { startDate: 'desc' } });
    const today = gymToday();
    return rows.map((f) => presentFreeze(f, today));
  }

  private async loadFreeze(subscriptionId: string, freezeId: string) {
    const f = await this.prisma.db.memberFreeze.findUnique({ where: { id: freezeId } });
    if (!f || f.subscriptionId !== subscriptionId) throw notFound('Freeze');
    return f;
  }

  /** Other active freezes on the subscription that overlap [start, end] (end null = open). */
  private async assertNoOverlap(subscriptionId: string, start: CalendarDate, end: CalendarDate | null, excludeId?: string) {
    const others = await this.prisma.db.memberFreeze.findMany({
      where: { subscriptionId, status: 'ACTIVE', ...(excludeId ? { id: { not: excludeId } } : {}) },
    });
    const clash = others.find((f) => {
      const fs = fromDbDate(f.startDate);
      const fe = fromDbDate(f.endDate);
      return (end === null || fs <= end) && (fe === null || fe >= start);
    });
    if (clash) {
      throw new AppError('FREEZE_OVERLAP', `Overlaps another freeze (${fromDbDate(clash.startDate)} → ${fromDbDate(clash.endDate) ?? 'open'})`, HttpStatus.CONFLICT);
    }
  }

  private assertLength(start: CalendarDate, end: CalendarDate | null) {
    if (end && frozenDays(start, end) > MAX_FREEZE_DAYS) {
      throw new AppError('FREEZE_TOO_LONG', `A freeze can last at most ${MAX_FREEZE_DAYS} days`, HttpStatus.BAD_REQUEST, { fieldErrors: { endDate: 'Too long' } });
    }
  }

  private async result(tx: ScopedTx, subscriptionId: string, freeze: MemberFreeze) {
    const today = gymToday();
    const sub = await tx.subscription.findUniqueOrThrow({ where: { id: subscriptionId }, include: ACTIVE_FREEZES });
    return { subscription: presentSubscription(sub, today), freeze: presentFreeze(freeze, today) };
  }

  async create(subscriptionId: string, input: z.infer<typeof createFreezeSchema>) {
    const sub = await this.subs.load(subscriptionId);
    const today = gymToday();
    if (sub.status === 'CANCELLED') throw new AppError('CANCELLED', 'A cancelled membership cannot be frozen');
    if (sub.pricingKind === 'DAY_PASS') throw new AppError('NOT_FREEZABLE', 'A day pass cannot be frozen');
    const subStart = fromDbDate(sub.startDate);
    const subEnd = fromDbDate(sub.endDate);
    const start = input.startDate ?? (today < subStart ? subStart : today);
    const end = input.endDate ?? null;
    if (start < subStart) {
      throw new AppError(
        'NOT_STARTED',
        `This membership only starts on ${subStart}, so there is nothing to freeze before then — freeze from ${subStart}, or move its dates with adjust`,
        400,
        { fieldErrors: { startDate: `Must be on or after ${subStart}` } },
      );
    }
    if (start > subEnd) throw new AppError('VALIDATION_FAILED', `The membership ends on ${subEnd}`, 400, { fieldErrors: { startDate: 'After the membership ends' } });
    if (start < addDays(today, -MAX_BACKDATE_DAYS)) {
      throw new AppError('VALIDATION_FAILED', `A freeze can start at most ${MAX_BACKDATE_DAYS} days ago`, 400, { fieldErrors: { startDate: 'Too far in the past' } });
    }
    if (end && end < start) throw new AppError('VALIDATION_FAILED', 'End must be on or after the start', 400, { fieldErrors: { endDate: 'Before start' } });
    this.assertLength(start, end);
    await this.assertNoOverlap(subscriptionId, start, end);

    const days = frozenDays(start, end);
    const newEnd = addDays(subEnd, days);
    return this.prisma.db.$transaction(async (tx) => {
      const freeze = await tx.memberFreeze.create({
        data: {
          tenantId: currentTenant().id,
          subscriptionId,
          startDate: toDbDate(start),
          endDate: end ? toDbDate(end) : null,
          reason: input.reason,
          status: 'ACTIVE',
          extendedDays: days,
          approvedById: ctx().userId ?? null,
        },
      });
      if (days) await tx.subscription.update({ where: { id: subscriptionId }, data: { endDate: toDbDate(newEnd) } });
      await this.subs.recordAdjustment(tx, sub, 'FREEZE', { startDate: sub.startDate, endDate: toDbDate(newEnd) }, input.reason);
      await this.subs.pushQueued(tx, sub, subEnd, newEnd);
      await this.audit.log(
        {
          action: 'subscription.frozen',
          entityType: 'Member',
          entityId: sub.memberId,
          summary: end
            ? `Froze ${sub.planName} for ${sub.member.fullName}: ${start} → ${end} (${days} days, now ends ${newEnd})`
            : `Froze ${sub.planName} for ${sub.member.fullName} from ${start} until further notice`,
          after: { freezeId: freeze.id, startDate: start, endDate: end, endDateNow: newEnd },
          reason: input.reason,
        },
        tx,
      );
      return this.result(tx, subscriptionId, freeze);
    });
  }

  /**
   * Member is back on `returnDate` (default today): the freeze covers the days before it and the
   * subscription end date is corrected to match. A future returnDate just changes a planned freeze.
   */
  async end(subscriptionId: string, freezeId: string, input: z.infer<typeof endFreezeSchema>) {
    const sub = await this.subs.load(subscriptionId);
    const freeze = await this.loadFreeze(subscriptionId, freezeId);
    if (freeze.status !== 'ACTIVE') throw new AppError('FREEZE_NOT_ACTIVE', 'This freeze is not active', HttpStatus.CONFLICT);
    const today = gymToday();
    const start = fromDbDate(freeze.startDate);
    const returnDate = input.returnDate ?? today;
    if (returnDate <= start) {
      throw new AppError('FREEZE_NOT_STARTED', `Back on ${returnDate} means no frozen days (the freeze starts ${start}) — cancel the freeze instead`, HttpStatus.CONFLICT, {
        fieldErrors: { returnDate: 'Must be after the freeze start' },
      });
    }
    const lastDay = addDays(returnDate, -1);
    this.assertLength(start, lastDay);
    await this.assertNoOverlap(subscriptionId, start, lastDay, freezeId);

    const days = frozenDays(start, lastDay);
    const delta = days - freeze.extendedDays;
    const newEnd = addDays(fromDbDate(sub.endDate), delta);
    const ended = returnDate <= today;
    return this.prisma.db.$transaction(async (tx) => {
      const f = await tx.memberFreeze.update({
        where: { id: freezeId },
        data: { endDate: toDbDate(lastDay), extendedDays: days, status: ended ? 'ENDED' : 'ACTIVE' },
      });
      if (delta) await tx.subscription.update({ where: { id: subscriptionId }, data: { endDate: toDbDate(newEnd) } });
      await this.subs.pushQueued(tx, sub, fromDbDate(sub.endDate), newEnd);
      const reason = ended ? `Back on ${returnDate} after ${days} frozen days` : `Freeze changed to end ${lastDay}`;
      await this.subs.recordAdjustment(tx, sub, ended ? 'UNFREEZE' : 'FREEZE', { startDate: sub.startDate, endDate: toDbDate(newEnd) }, reason);
      await this.audit.log(
        {
          action: ended ? 'subscription.unfrozen' : 'subscription.freeze_changed',
          entityType: 'Member',
          entityId: sub.memberId,
          summary: `${ended ? 'Unfroze' : 'Changed freeze on'} ${sub.planName} for ${sub.member.fullName}: ${days} frozen days, now ends ${newEnd}`,
          before: { endDate: fromDbDate(freeze.endDate), extendedDays: freeze.extendedDays },
          after: { endDate: lastDay, extendedDays: days, subscriptionEndDate: newEnd },
        },
        tx,
      );
      return this.result(tx, subscriptionId, f);
    });
  }

  /**
   * The member is not frozen on [from, to] after all (e.g. they came in): the freeze is shortened at
   * either end, split in two around days in the middle, or cancelled when nothing is left. The
   * membership end date moves back by the days no longer frozen.
   */
  async unfreezeDays(subscriptionId: string, freezeId: string, input: z.infer<typeof unfreezeDaysSchema>) {
    const sub = await this.subs.load(subscriptionId);
    const freeze = await this.loadFreeze(subscriptionId, freezeId);
    if (freeze.status !== 'ACTIVE' && freeze.status !== 'ENDED') throw new AppError('FREEZE_NOT_ACTIVE', 'This freeze was cancelled', HttpStatus.CONFLICT);
    const fStart = fromDbDate(freeze.startDate);
    const fEnd = fromDbDate(freeze.endDate); // null = open-ended
    const from = input.from < fStart ? fStart : input.from;
    const to = input.to ?? input.from;
    if (to < fStart || (fEnd && from > fEnd)) {
      throw new AppError('NOT_FROZEN', `These days are not in this freeze (${fStart} → ${fEnd ?? 'open'})`, HttpStatus.BAD_REQUEST, { fieldErrors: { from: 'Not frozen' } });
    }
    const left = from > fStart ? { start: fStart, end: addDays(from, -1) } : null;
    const right = !fEnd || to < fEnd ? { start: addDays(to, 1), end: fEnd } : null;
    if (!left && !right) return this.cancel(subscriptionId, freezeId, input.reason);

    const keep = left ?? right!;
    const extra = left && right ? right : null;
    const days = frozenDays(keep.start, keep.end) + (extra ? frozenDays(extra.start, extra.end) : 0);
    const delta = days - freeze.extendedDays;
    const oldEnd = fromDbDate(sub.endDate);
    const newEnd = addDays(oldEnd, delta);
    const removed = frozenDays(from, to > (fEnd ?? to) ? fEnd! : to);
    return this.prisma.db.$transaction(async (tx) => {
      const f = await tx.memberFreeze.update({
        where: { id: freezeId },
        data: { startDate: toDbDate(keep.start), endDate: keep.end ? toDbDate(keep.end) : null, extendedDays: frozenDays(keep.start, keep.end) },
      });
      if (extra) {
        await tx.memberFreeze.create({
          data: {
            tenantId: currentTenant().id,
            subscriptionId,
            startDate: toDbDate(extra.start),
            endDate: extra.end ? toDbDate(extra.end) : null,
            reason: freeze.reason,
            status: freeze.status,
            extendedDays: frozenDays(extra.start, extra.end),
            approvedById: ctx().userId ?? null,
          },
        });
      }
      if (delta) await tx.subscription.update({ where: { id: subscriptionId }, data: { endDate: toDbDate(newEnd) } });
      await this.subs.pushQueued(tx, sub, oldEnd, newEnd);
      await this.subs.recordAdjustment(tx, sub, 'UNFREEZE', { startDate: sub.startDate, endDate: toDbDate(newEnd) }, `Unfroze ${from === to ? from : `${from} → ${to}`}: ${input.reason}`);
      await this.audit.log(
        {
          action: 'subscription.freeze_changed',
          entityType: 'Member',
          entityId: sub.memberId,
          summary: `Unfroze ${removed} day${removed === 1 ? '' : 's'} (${from === to ? from : `${from} → ${to}`}) of ${sub.planName} for ${sub.member.fullName}${extra ? ', freeze split in two' : ''}; now ends ${newEnd}`,
          before: { startDate: fStart, endDate: fEnd, extendedDays: freeze.extendedDays },
          after: { kept: keep, split: extra, subscriptionEndDate: newEnd },
          reason: input.reason,
        },
        tx,
      );
      return this.result(tx, subscriptionId, f);
    });
  }

  /** Undo a freeze entirely (entered by mistake, or plans changed): days added are taken back. */
  async cancel(subscriptionId: string, freezeId: string, reason: string) {
    const sub = await this.subs.load(subscriptionId);
    const freeze = await this.loadFreeze(subscriptionId, freezeId);
    if (freeze.status !== 'ACTIVE') throw new AppError('FREEZE_NOT_ACTIVE', 'Only an active freeze can be cancelled', HttpStatus.CONFLICT);
    const newEnd = addDays(fromDbDate(sub.endDate), -freeze.extendedDays);
    return this.prisma.db.$transaction(async (tx) => {
      const f = await tx.memberFreeze.update({ where: { id: freezeId }, data: { status: 'CANCELLED', extendedDays: 0 } });
      if (freeze.extendedDays) await tx.subscription.update({ where: { id: subscriptionId }, data: { endDate: toDbDate(newEnd) } });
      await this.subs.recordAdjustment(tx, sub, 'CORRECT', { startDate: sub.startDate, endDate: toDbDate(newEnd) }, `Freeze cancelled: ${reason}`);
      await this.audit.log(
        {
          action: 'subscription.freeze_cancelled',
          entityType: 'Member',
          entityId: sub.memberId,
          summary: `Cancelled freeze on ${sub.planName} for ${sub.member.fullName}${freeze.extendedDays ? ` (−${freeze.extendedDays} days, now ends ${newEnd})` : ''}`,
          before: { freezeId, startDate: fromDbDate(freeze.startDate), endDate: fromDbDate(freeze.endDate) },
          reason,
        },
        tx,
      );
      return this.result(tx, subscriptionId, f);
    });
  }

  // ---------- Legacy suspend/resume (kept for existing clients) ----------

  /** Old "suspend": an open-ended freeze starting today. */
  suspend(subscriptionId: string, reason: string) {
    return this.create(subscriptionId, { startDate: gymToday(), endDate: null, reason });
  }

  /** Old "resume": ends the freeze running today (or cancels it if it only started today). */
  async resume(subscriptionId: string) {
    await this.subs.load(subscriptionId);
    const today = gymToday();
    const freezes = await this.prisma.db.memberFreeze.findMany({ where: { subscriptionId, status: 'ACTIVE' } });
    const current = freezeOn(freezes, today);
    if (!current) throw new AppError('NOT_FROZEN', 'This membership is not frozen today');
    if (fromDbDate(current.startDate) === today) return this.cancel(subscriptionId, current.id, 'Resumed the same day');
    return this.end(subscriptionId, current.id, { returnDate: today });
  }
}
