import { ForbiddenException, Injectable } from '@nestjs/common';
import type { Subscription } from '@prisma/client';
import type { z } from 'zod';
import {
  addDays,
  diffDays,
  formatMoney,
  periodEndDate,
  type adjustSubscriptionSchema,
  type createSubscriptionSchema,
  type extendSubscriptionSchema,
} from '../shared';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday, hasPermission } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { presentSubscription, summarize } from '../members/membership.util';

type CreateInput = z.infer<typeof createSubscriptionSchema>;

@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Work out what a new subscription would look like without saving it,
   * so the UI can show the exact dates and price before staff confirm.
   */
  async preview(memberId: string, input: CreateInput) {
    const tenant = currentTenant();
    const today = gymToday();
    const member = await this.prisma.db.member.findUnique({
      where: { id: memberId },
      include: { subscriptions: { orderBy: { endDate: 'desc' } } },
    });
    if (!member) throw notFound('Member');
    if (member.archivedAt) throw new AppError('MEMBER_ARCHIVED', 'Restore this member before giving them a membership');
    const plan = await this.prisma.db.membershipPlan.findUnique({ where: { id: input.planId } });
    if (!plan) throw notFound('Plan');
    if (plan.status !== 'ACTIVE') throw new AppError('PLAN_ARCHIVED', 'This plan is no longer offered');

    const summary = summarize(member.subscriptions, today, tenant.expiringSoonDays);
    const live = member.subscriptions.filter((s) => s.status !== 'CANCELLED');
    const latest = live[0] ?? null; // ordered by endDate desc

    const mode = input.startMode === 'DEFAULT' ? tenant.renewalMode : input.startMode;
    let startDate: string;
    if (mode === 'CUSTOM') startDate = input.startDate!;
    else if (mode === 'IMMEDIATE') startDate = today;
    else startDate = summary.validUntil && summary.validUntil >= today ? addDays(summary.validUntil, 1) : today;
    const endDate = periodEndDate(startDate, plan.durationValue, plan.durationUnit);

    const price = input.price ?? plan.price;
    const overridden = price !== plan.price;

    const kind = !latest ? ('NEW' as const) : latest.planId !== plan.id ? ('PLAN_CHANGE' as const) : ('RENEWAL' as const);
    const overlapsWith = live
      .filter((s) => fromDbDate(s.startDate) <= endDate && fromDbDate(s.endDate) >= startDate)
      .map((s) => ({ id: s.id, planName: s.planName, startDate: fromDbDate(s.startDate), endDate: fromDbDate(s.endDate) }));

    return {
      member,
      plan,
      kind,
      startMode: mode,
      startDate,
      endDate,
      listPrice: plan.price,
      price,
      overridden,
      previousSubscriptionId: latest?.id ?? null,
      overlapsWith,
      currentValidUntil: summary.validUntil,
    };
  }

  async create(memberId: string, input: CreateInput) {
    const p = await this.preview(memberId, input);
    if (p.overridden) {
      if (!hasPermission('subscriptions.override_price')) {
        throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to give special prices' });
      }
      if (!input.priceOverrideReason) {
        throw new AppError('VALIDATION_FAILED', 'Explain why this member gets a special price', 400, {
          fieldErrors: { priceOverrideReason: 'A reason is required for a special price' },
        });
      }
    }
    if (input.startMode === 'CUSTOM' && p.startDate < addDays(gymToday(), -366)) {
      throw new AppError('VALIDATION_FAILED', 'Start date is more than a year in the past', 400, {
        fieldErrors: { startDate: 'Too far in the past' },
      });
    }
    const currency = currentTenant().currency;
    return this.prisma.db.$transaction(async (tx) => {
      const sub = await tx.subscription.create({
        data: {
          tenantId: currentTenant().id,
          memberId,
          planId: p.plan.id,
          planName: p.plan.name,
          kind: p.kind,
          startDate: toDbDate(p.startDate),
          endDate: toDbDate(p.endDate),
          listPrice: p.listPrice,
          price: p.price,
          priceOverrideReason: p.overridden ? input.priceOverrideReason : null,
          previousSubscriptionId: p.previousSubscriptionId,
          createdById: ctx().userId,
        },
      });
      const verb = p.kind === 'NEW' ? 'Activated' : p.kind === 'RENEWAL' ? 'Renewed' : 'Changed plan to';
      await this.audit.log(
        {
          action: `subscription.${p.kind.toLowerCase()}`,
          entityType: 'Member',
          entityId: memberId,
          summary: `${verb} ${p.plan.name} for ${p.member.fullName}: ${p.startDate} → ${p.endDate}`,
          after: { subscriptionId: sub.id, startDate: p.startDate, endDate: p.endDate, price: p.price },
        },
        tx,
      );
      if (p.overridden) {
        await this.audit.log(
          {
            action: 'subscription.price_override',
            entityType: 'Member',
            entityId: memberId,
            summary: `Special price for ${p.member.fullName}: ${formatMoney(p.price, currency)} instead of ${formatMoney(p.listPrice, currency)}`,
            before: { price: p.listPrice },
            after: { price: p.price, subscriptionId: sub.id },
            reason: input.priceOverrideReason,
          },
          tx,
        );
      }
      return presentSubscription(sub, gymToday());
    });
  }

  private async load(id: string) {
    const sub = await this.prisma.db.subscription.findUnique({ where: { id }, include: { member: { select: { fullName: true } } } });
    if (!sub) throw notFound('Membership');
    return sub;
  }

  private async save(
    sub: Subscription & { member: { fullName: string } },
    data: Partial<Subscription>,
    audit: { action: string; summary: string; reason?: string | null },
    tx?: ScopedTx,
  ) {
    const run = async (t: ScopedTx) => {
      const updated = await t.subscription.update({ where: { id: sub.id }, data });
      await this.audit.log(
        {
          action: audit.action,
          entityType: 'Member',
          entityId: sub.memberId,
          summary: `${audit.summary} (${sub.planName}, ${sub.member.fullName})`,
          before: { status: sub.status, startDate: fromDbDate(sub.startDate), endDate: fromDbDate(sub.endDate) },
          after: { status: updated.status, startDate: fromDbDate(updated.startDate), endDate: fromDbDate(updated.endDate) },
          reason: audit.reason,
        },
        t,
      );
      return presentSubscription(updated, gymToday());
    };
    return tx ? run(tx) : this.prisma.db.$transaction(run);
  }

  async extend(id: string, input: z.infer<typeof extendSubscriptionSchema>) {
    const sub = await this.load(id);
    if (sub.status === 'CANCELLED') throw new AppError('CANCELLED', 'A cancelled membership cannot be extended');
    const endDate = addDays(fromDbDate(sub.endDate), input.days);
    return this.save(sub, { endDate: toDbDate(endDate) }, { action: 'subscription.extended', summary: `Extended by ${input.days} days to ${endDate}`, reason: input.reason });
  }

  async adjust(id: string, input: z.infer<typeof adjustSubscriptionSchema>) {
    const sub = await this.load(id);
    if (sub.status === 'CANCELLED') throw new AppError('CANCELLED', 'A cancelled membership cannot be changed');
    const startDate = input.startDate ?? fromDbDate(sub.startDate);
    if (input.endDate < startDate) {
      throw new AppError('VALIDATION_FAILED', 'End date must be on or after the start date', 400, { fieldErrors: { endDate: 'Before start date' } });
    }
    return this.save(
      sub,
      { startDate: toDbDate(startDate), endDate: toDbDate(input.endDate) },
      { action: 'subscription.dates_adjusted', summary: `Dates changed to ${startDate} → ${input.endDate}`, reason: input.reason },
    );
  }

  async suspend(id: string, reason: string) {
    const sub = await this.load(id);
    const today = gymToday();
    if (sub.status !== 'ACTIVE') throw new AppError('NOT_ACTIVE', 'Only an active membership can be suspended');
    if (fromDbDate(sub.startDate) > today || fromDbDate(sub.endDate) < today) {
      throw new AppError('NOT_CURRENT', 'Only the membership that is running today can be suspended');
    }
    return this.save(
      sub,
      { status: 'SUSPENDED', suspendedAt: toDbDate(today), suspendedReason: reason },
      { action: 'subscription.suspended', summary: 'Suspended membership', reason },
    );
  }

  /** Resuming pushes the end date forward by the number of days the membership was frozen. */
  async resume(id: string) {
    const sub = await this.load(id);
    if (sub.status !== 'SUSPENDED' || !sub.suspendedAt) throw new AppError('NOT_SUSPENDED', 'This membership is not suspended');
    const today = gymToday();
    const frozenDays = Math.max(0, diffDays(fromDbDate(sub.suspendedAt), today));
    const endDate = addDays(fromDbDate(sub.endDate), frozenDays);
    return this.save(
      sub,
      { status: 'ACTIVE', suspendedAt: null, suspendedReason: null, endDate: toDbDate(endDate) },
      { action: 'subscription.resumed', summary: `Resumed after ${frozenDays} days — now ends ${endDate}` },
    );
  }

  async cancel(id: string, reason: string) {
    const sub = await this.load(id);
    if (sub.status === 'CANCELLED') throw new AppError('CANCELLED', 'This membership is already cancelled');
    return this.save(
      sub,
      { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason },
      {
        action: 'subscription.cancelled',
        summary: `Cancelled membership${sub.amountPaid > 0 ? ' (payments kept as member credit)' : ''}`,
        reason,
      },
    );
  }
}
