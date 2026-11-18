import { ForbiddenException, HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type BillingAccount, type Member, type MembershipPlan, type PlanPriceOption, type Subscription } from '@prisma/client';
import type { z } from 'zod';
import {
  addDays,
  diffDays,
  formatMoney,
  periodEndDate,
  type OverlapResolution,
  type adjustSubscriptionSchema,
  type CalendarDate,
  type createSubscriptionSchema,
  type extendSubscriptionSchema,
  type groupSubscriptionsSchema,
  type membershipOverlapQuerySchema,
} from '../shared';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday, hasPermission } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { BranchesService } from '../branches/branches.service';
import { ACTIVE_FREEZES, presentFreeze, presentSubscription, summarize, type SubscriptionRow } from '../members/membership.util';
import { DiscountsService } from '../discounts/discounts.service';
import { presentPricing, priceWithDiscounts, type Candidate } from '../discounts/pricing';
import { PaymentsService } from '../payments/payments.service';
import { LedgerService, type Payer } from '../payments/ledger.service';
import { InvoicesService } from '../invoices/invoices.service';

type CreateInput = z.infer<typeof createSubscriptionSchema>;
type GroupInput = z.infer<typeof groupSubscriptionsSchema>;
type SaleInput = Pick<
  CreateInput,
  'planId' | 'priceOptionId' | 'startMode' | 'startDate' | 'price' | 'priceOverrideReason' | 'discountIds' | 'promotionCode' | 'applyAutomaticDiscounts' | 'discountReason'
>;
/** Discount candidates and the facts their rules need, loaded once per sale (or group sale). */
type PricingInputs = { candidates: Candidate[]; memberGroupId: string | null; groupSize: number; redemptions: Map<string, number> };
type Computed = ReturnType<SubscriptionsService['compute']>;
type Sale = { plan: MembershipPlan; option: PlanPriceOption };
type MemberWithSubs = Member & { subscriptions: SubscriptionRow[] };
type AdjustmentType = 'EXTEND' | 'SHORTEN' | 'CORRECT' | 'FREEZE' | 'UNFREEZE';

const MEMBER_SUBS = { subscriptions: { orderBy: { endDate: 'desc' as const }, include: ACTIVE_FREEZES } };

@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly branches: BranchesService,
    private readonly discounts: DiscountsService,
    private readonly payments: PaymentsService,
    private readonly ledger: LedgerService,
    private readonly invoices: InvoicesService,
  ) {}

  // ---------- Resolving what is sold and who pays ----------

  /** The plan + price option being sold: an explicit option, or the plan's default option. */
  async resolveSale(input: Pick<SaleInput, 'planId' | 'priceOptionId'>): Promise<Sale> {
    let option: PlanPriceOption | null;
    if (input.priceOptionId) {
      option = await this.prisma.db.planPriceOption.findUnique({ where: { id: input.priceOptionId } });
      if (!option || (input.planId && option.planId !== input.planId)) throw notFound('Price option');
    } else {
      option = await this.prisma.db.planPriceOption.findFirst({ where: { planId: input.planId!, isDefault: true } });
    }
    const plan = await this.prisma.db.membershipPlan.findUnique({ where: { id: option?.planId ?? input.planId! } });
    if (!plan) throw notFound('Plan');
    if (!option) throw new AppError('NO_PRICE_OPTION', `"${plan.name}" has no price option to sell`);
    if (plan.status !== 'ACTIVE') throw new AppError('PLAN_ARCHIVED', 'This plan is no longer offered');
    if (option.status !== 'ACTIVE') throw new AppError('OPTION_ARCHIVED', `"${option.label}" is no longer offered`);
    return { plan, option };
  }

  /** An active billing account, or null. */
  async resolveAccount(id: string | null | undefined) {
    if (!id) return null;
    const account = await this.prisma.db.billingAccount.findUnique({ where: { id } });
    if (!account) {
      throw new AppError('BILLING_ACCOUNT_NOT_FOUND', 'Billing account not found', HttpStatus.BAD_REQUEST, { fieldErrors: { billingAccountId: 'Unknown account' } });
    }
    if (!account.isActive) {
      throw new AppError('BILLING_ACCOUNT_INACTIVE', `${account.name} is inactive`, HttpStatus.BAD_REQUEST, { fieldErrors: { billingAccountId: 'Account is inactive' } });
    }
    return account;
  }

  private async assertInGroup(memberId: string, groupId: string) {
    return this.loadGroupMembership(memberId, groupId);
  }

  private async loadGroupMembership(memberId: string, groupId: string) {
    const row = await this.prisma.db.groupMember.findFirst({ where: { groupId, memberId, leftAt: null }, include: { group: true } });
    if (!row) {
      throw new AppError('NOT_IN_GROUP', 'This member is not in that group', HttpStatus.BAD_REQUEST, { fieldErrors: { memberGroupId: 'Not a member of this group' } });
    }
    if (row.group.status !== 'ACTIVE') throw new AppError('GROUP_ARCHIVED', `${row.group.name} is archived`);
    return row.group;
  }

  /** A special price replaces discounts: picking both is a mistake. */
  private assertNotBoth(input: SaleInput) {
    if (input.price !== undefined && (input.discountIds.length || input.promotionCode)) {
      throw new AppError('DISCOUNT_WITH_SPECIAL_PRICE', 'Use either a special price or discounts, not both', 400, {
        fieldErrors: { price: 'Remove the special price to apply discounts' },
      });
    }
  }

  /** First discount or code staff asked for that cannot be used for this sale. */
  private explicitFailure(c: Computed) {
    return c.pricing.skipped.find((s) => s.candidate.explicit && s.reason !== 'BETTER_DISCOUNT_APPLIED') ?? null;
  }

  // ---------- Preview / create ----------

  /**
   * Works out dates and price for one member without database access, so single and group sales
   * share exactly the same rules.
   */
  private compute(member: MemberWithSubs, sale: Sale, input: SaleInput, pricing: PricingInputs, onOverlap?: OverlapResolution) {
    const tenant = currentTenant();
    const today = gymToday();
    const { plan, option } = sale;
    const summary = summarize(member.subscriptions, today, tenant.expiringSoonDays);
    const live = member.subscriptions.filter((s) => s.status !== 'CANCELLED');
    const latest = live.at(0) ?? null; // ordered by endDate desc

    // Day passes are for today unless a date is chosen.
    const fallback = option.pricingKind === 'DAY_PASS' ? 'IMMEDIATE' : tenant.renewalMode;
    const mode = input.startMode === 'DEFAULT' ? fallback : input.startMode;
    let startDate: CalendarDate;
    // After the current one = after everything already sold (the latest end), so it never overlaps.
    const latestEnd = latest ? fromDbDate(latest.endDate) : null;
    if (mode === 'CUSTOM') startDate = input.startDate!;
    else if (mode === 'IMMEDIATE') startDate = today;
    else startDate = latestEnd && latestEnd >= today ? addDays(latestEnd, 1) : today;

    const endFor = (start: CalendarDate): CalendarDate =>
      option.pricingKind === 'PERIOD'
        ? periodEndDate(start, option.durationValue!, option.durationUnit!)
        : option.pricingKind === 'VISIT_PACK'
          ? addDays(start, option.validityDays! - 1)
          : start;
    const overlapping = (start: CalendarDate, end: CalendarDate) =>
      live.filter((s) => fromDbDate(s.startDate) <= end && fromDbDate(s.endDate) >= start);
    let endDate = endFor(startDate);
    // START_AFTER: move past whatever it overlaps, again if that lands on the next one.
    if (onOverlap === 'START_AFTER') {
      for (let hits = overlapping(startDate, endDate); hits.length; hits = overlapping(startDate, endDate)) {
        startDate = addDays(hits.map((h) => fromDbDate(h.endDate)).sort().at(-1)!, 1);
        endDate = endFor(startDate);
      }
    }

    const listPrice = option.basePrice;
    const offerPrice = option.salePrice ?? option.basePrice;
    const isNewMember = live.length === 0;
    const isReturning = live.length > 0 && summary.status === 'EXPIRED';
    // A special price replaces discounts; automatic ones are reported as not applied.
    const discounts =
      input.price === undefined
        ? priceWithDiscounts(pricing.candidates, {
            today,
            currency: tenant.currency,
            planId: plan.id,
            option,
            offerPrice,
            memberGroupId: pricing.memberGroupId,
            groupSize: pricing.groupSize,
            isNewMember,
            isReturning,
            memberRedemptions: pricing.redemptions,
          })
        : {
            applied: [],
            skipped: pricing.candidates.map((c) => ({ candidate: c, reason: 'SPECIAL_PRICE' as const, message: 'A special price was given instead' })),
            total: 0,
            price: offerPrice,
          };
    const price = input.price ?? discounts.price;
    const overridden = input.price !== undefined && input.price !== offerPrice;

    const kind = !latest ? ('NEW' as const) : latest.planId !== plan.id ? ('PLAN_CHANGE' as const) : ('RENEWAL' as const);
    const hits = overlapping(startDate, endDate);
    const overlapsWith = hits.map((s) => ({ id: s.id, planName: s.planName, startDate: fromDbDate(s.startDate), endDate: fromDbDate(s.endDate) }));
    const hasUpcoming = live.some((s) => fromDbDate(s.startDate) > today);
    // REPLACE: each overlapped membership ends the day before this one starts.
    const replaceEnd = addDays(startDate, -1);
    const replaces =
      onOverlap === 'REPLACE'
        ? hits.map((s) => {
            const oldStart = fromDbDate(s.startDate);
            const oldEnd = fromDbDate(s.endDate);
            const problem =
              oldStart >= startDate
                ? `${s.planName} (${oldStart} → ${oldEnd}) starts on or after the new membership — cancel it instead, or start after it`
                : s.status === 'SUSPENDED' || s.freezes?.some((f) => f.status === 'ACTIVE' && (!f.endDate || fromDbDate(f.endDate) >= startDate))
                  ? `${s.planName} is frozen across the new start date — end the freeze first`
                  : null;
            const totalDays = diffDays(oldStart, oldEnd) + 1;
            const unusedDays = Math.max(0, diffDays(replaceEnd, oldEnd));
            const unusedValue =
              s.pricingKind === 'VISIT_PACK' && s.visitLimit
                ? Math.round((s.price * Math.max(0, s.visitLimit - s.visitsUsed)) / s.visitLimit)
                : Math.round((s.price * unusedDays) / totalDays);
            return {
              id: s.id,
              planName: s.planName,
              startDate: oldStart,
              endDate: oldEnd,
              newEndDate: replaceEnd,
              unusedDays,
              /** Share of its price not used (days left, or visits left for a visit pack); a suggestion, not credited. */
              unusedValue,
              amountPaid: s.amountPaid,
              problem,
            };
          })
        : [];

    return {
      kind,
      startMode: mode,
      startDate,
      endDate,
      pricingKind: option.pricingKind,
      visitLimit: option.visitLimit,
      listPrice,
      /** Saving from the option's sale price. */
      saleSaving: listPrice - offerPrice,
      offerPrice,
      /** Sale saving + discounts. */
      discountAmount: listPrice - offerPrice + discounts.total,
      pricing: discounts,
      price,
      overridden,
      previousSubscriptionId: latest?.id ?? null,
      overlapsWith,
      onOverlap: onOverlap ?? null,
      replaces,
      /** Saved as stacked: STACK chosen and it really overlaps. */
      stacked: onOverlap === 'STACK' && hits.length > 0,
      hasUpcoming,
      currentValidUntil: summary.validUntil,
      /** Memberships not over yet (current and coming), oldest first: dates a new one cannot use. */
      takenRanges: live
        .filter((s) => fromDbDate(s.endDate) >= today)
        .map((s) => ({ id: s.id, planName: s.planName, startDate: fromDbDate(s.startDate), endDate: fromDbDate(s.endDate) }))
        .sort((a, b) => a.startDate.localeCompare(b.startDate)),
      /** The day after everything already sold (or today): a start that never overlaps. */
      firstFreeDate: latestEnd && latestEnd >= today ? addDays(latestEnd, 1) : today,
    };
  }

  private async loadMember(memberId: string): Promise<MemberWithSubs> {
    const member = await this.prisma.db.member.findUnique({ where: { id: memberId }, include: MEMBER_SUBS });
    if (!member) throw notFound('Member');
    if (member.mergedIntoId) throw new AppError('MEMBER_MERGED', 'This record was merged into another member');
    if (member.archivedAt) throw new AppError('MEMBER_ARCHIVED', 'Restore this member before giving them a membership');
    return member;
  }

  /** What a new subscription would look like, so staff can confirm dates and price first. */
  async preview(memberId: string, input: CreateInput) {
    this.assertNotBoth(input);
    const member = await this.loadMember(memberId);
    const sale = await this.resolveSale(input);
    const account = await this.resolveAccount(input.billingAccountId);
    const memberGroupId = input.memberGroupId ?? account?.groupId ?? null;
    const group = memberGroupId ? await this.assertInGroup(memberId, memberGroupId) : null;
    const branchId = input.branchId ? (await this.branches.assertBranch(input.branchId)).id : member.branchId;
    const candidates = await this.discounts.loadCandidates({
      discountIds: input.discountIds,
      promotionCode: input.promotionCode,
      groupDefaultDiscountId: group?.defaultDiscountId,
      automatic: input.applyAutomaticDiscounts,
    });
    const pricing: PricingInputs = {
      candidates,
      memberGroupId,
      groupSize: await this.discounts.groupSize(memberGroupId),
      redemptions: (await this.discounts.memberRedemptions([member.id], candidates)).get(member.id) ?? new Map(),
    };
    const c = this.compute(member, sale, input, pricing, input.onOverlap);
    const blocked = c.replaces.find((r) => r.problem);
    if (blocked) throw new AppError('REPLACE_NOT_POSSIBLE', blocked.problem!, HttpStatus.CONFLICT, { overlapsWith: c.overlapsWith });
    return { member, ...sale, account, memberGroupId, branchId, ...c };
  }

  async presentPreview(p: Awaited<ReturnType<SubscriptionsService['preview']>>) {
    const { member, plan, option, account, pricing, ...rest } = p;
    const credit = await this.payments.creditOutlook(account ? { billingAccountId: account.id } : { memberId: member.id }, p.price);
    return {
      ...rest,
      credit,
      discounts: presentPricing(pricing),
      planName: plan.name,
      priceOption: { id: option.id, label: option.label, pricingKind: option.pricingKind },
      billingAccount: account ? { id: account.id, name: account.name, payerType: account.payerType } : null,
      payer: account ? ('ACCOUNT' as const) : ('MEMBER' as const),
    };
  }

  private assertOverrideAllowed(overridden: boolean, reason: string | null) {
    if (!overridden) return;
    if (!hasPermission('subscriptions.override_price')) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to give special prices' });
    }
    if (!reason) {
      throw new AppError('VALIDATION_FAILED', 'Explain why this member gets a special price', 400, {
        fieldErrors: { priceOverrideReason: 'A reason is required for a special price' },
      });
    }
  }

  /** REPLACE: the memberships a sale replaces end the day before it starts (recorded and audited). */
  private async applyReplacements(tx: ScopedTx, member: Member, sale: Sale, c: Computed) {
    for (const r of c.replaces) {
      const old = await tx.subscription.findUniqueOrThrow({ where: { id: r.id } });
      await tx.subscription.update({ where: { id: r.id }, data: { endDate: toDbDate(r.newEndDate) } });
      const why = `Replaced by ${sale.plan.name} (${sale.option.label}) from ${c.startDate}`;
      await this.recordAdjustment(tx, old, 'SHORTEN', { startDate: old.startDate, endDate: toDbDate(r.newEndDate) }, why);
      await this.audit.log(
        {
          action: 'subscription.replaced',
          entityType: 'Member',
          entityId: member.id,
          summary: `${r.planName} now ends ${r.newEndDate} instead of ${r.endDate} (${member.fullName}): ${why}`,
          before: { subscriptionId: r.id, endDate: r.endDate },
          after: { subscriptionId: r.id, endDate: r.newEndDate, unusedDays: r.unusedDays, unusedValue: r.unusedValue },
        },
        tx,
      );
    }
  }

  /**
   * A sale may not silently overlap another membership: staff choose START_AFTER, REPLACE or
   * STACK. Changing or doubling up memberships (REPLACE / STACK) is a date adjustment.
   */
  private assertOverlapHandled(c: Computed) {
    if (!c.overlapsWith.length || c.onOverlap === 'START_AFTER') return;
    if (!c.onOverlap) {
      const first = c.overlapsWith[0];
      throw new AppError(
        'OVERLAP',
        `These dates overlap ${first.planName} (${first.startDate} → ${first.endDate}). Choose to start after it, replace it, or keep both.`,
        HttpStatus.CONFLICT,
        { overlapsWith: c.overlapsWith },
      );
    }
    this.assertMayResolve(c.onOverlap);
  }

  private assertMayResolve(onOverlap: OverlapResolution) {
    if (onOverlap === 'START_AFTER' || hasPermission('subscriptions.adjust')) return;
    throw new ForbiddenException({
      code: 'FORBIDDEN',
      message: onOverlap === 'REPLACE' ? 'You do not have permission to shorten another membership' : 'You do not have permission to run two memberships at once',
    });
  }

  private assertStartNotTooOld(input: SaleInput, startDate: CalendarDate) {
    if (input.startMode === 'CUSTOM' && startDate < addDays(gymToday(), -366)) {
      throw new AppError('VALIDATION_FAILED', 'Start date is more than a year in the past', 400, { fieldErrors: { startDate: 'Too far in the past' } });
    }
  }

  /** Inserts the subscription row and its audit entries. */
  private async insert(
    tx: ScopedTx,
    member: Member,
    sale: Sale,
    c: Computed,
    extra: {
      account: BillingAccount | null;
      memberGroupId: string | null;
      branchId: string | null;
      priceOverrideReason: string | null;
      discountReason: string | null;
      /** Sold on top of other memberships on purpose (never moved when those are extended). */
      stackReason?: string | null;
    },
  ) {
    const tenant = currentTenant();
    const { plan, option } = sale;
    const sub = await tx.subscription.create({
      data: {
        tenantId: tenant.id,
        memberId: member.id,
        planId: plan.id,
        planName: plan.name,
        priceOptionId: option.id,
        priceOptionName: option.label,
        pricingKind: option.pricingKind,
        durationValue: option.durationValue,
        durationUnit: option.durationUnit,
        visitLimit: option.visitLimit,
        currency: option.currency,
        kind: c.kind,
        startDate: toDbDate(c.startDate),
        endDate: toDbDate(c.endDate),
        listPrice: c.listPrice,
        discountAmount: c.discountAmount,
        price: c.price,
        priceOverrideReason: c.overridden ? extra.priceOverrideReason : null,
        previousSubscriptionId: c.previousSubscriptionId,
        branchId: extra.branchId,
        memberGroupId: extra.memberGroupId,
        billingAccountId: extra.account?.id ?? null,
        isStacked: !!extra.stackReason,
        stackReason: extra.stackReason ?? null,
        createdById: ctx().userId,
      },
    });
    await this.discounts.recordApplied(tx, sub, c.pricing.applied, {
      saleSaving: c.saleSaving,
      saleLabel: `Sale price (${option.label})`,
      reason: extra.discountReason,
    });
    const verb = c.kind === 'NEW' ? 'Activated' : c.kind === 'RENEWAL' ? 'Renewed' : 'Changed plan to';
    const what = `${plan.name} (${option.label})`;
    const discountNote = c.pricing.applied.length ? ` — ${c.pricing.applied.map((l) => l.label).join(', ')}` : '';
    await this.audit.log(
      {
        action: `subscription.${c.kind.toLowerCase()}`,
        entityType: 'Member',
        entityId: member.id,
        summary: `${verb} ${what} for ${member.fullName}: ${c.startDate} → ${c.endDate}${discountNote}${extra.account ? ` — paid by ${extra.account.name}` : ''}`,
        after: {
          subscriptionId: sub.id,
          priceOptionId: option.id,
          startDate: c.startDate,
          endDate: c.endDate,
          listPrice: c.listPrice,
          discountAmount: c.discountAmount,
          price: c.price,
          discounts: c.pricing.applied.map((l) => ({ discountId: l.candidate.discount.id, promotionId: l.candidate.promotion?.id ?? null, amount: l.amount })),
          billingAccountId: extra.account?.id ?? null,
        },
      },
      tx,
    );
    if (c.overridden) {
      await this.audit.log(
        {
          action: 'subscription.price_override',
          entityType: 'Member',
          entityId: member.id,
          summary: `Special price for ${member.fullName}: ${formatMoney(c.price, tenant.currency)} instead of ${formatMoney(c.offerPrice, tenant.currency)}`,
          before: { price: c.offerPrice },
          after: { price: c.price, subscriptionId: sub.id },
          reason: extra.priceOverrideReason,
        },
        tx,
      );
    }
    return sub;
  }

  /**
   * `creditMustCover`: the sale is paid from credit alone (a member renewing in the app); if, after
   * what they already owe, their credit no longer covers the whole price, nothing is saved (409).
   */
  async create(memberId: string, input: CreateInput, opts: { creditMustCover?: boolean } = {}) {
    const p = await this.preview(memberId, input);
    this.assertOverrideAllowed(p.overridden, input.priceOverrideReason);
    this.assertStartNotTooOld(input, p.startDate);
    const failed = this.explicitFailure(p);
    if (failed) {
      throw new AppError('DISCOUNT_NOT_ELIGIBLE', failed.message, 400, {
        reason: failed.reason,
        fieldErrors: { [failed.candidate.source === 'PROMOTION' ? 'promotionCode' : 'discountIds']: failed.message },
      });
    }
    this.assertOverlapHandled(p);
    const payer: Payer = p.account ? { billingAccountId: p.account.id } : { memberId: p.member.id };
    const payerName = p.account?.name ?? p.member.fullName;
    const { sub, paymentId, creditUsed } = await this.prisma.db.$transaction(async (tx) => {
      await this.applyReplacements(tx, p.member, p, p);
      const sub = await this.insert(tx, p.member, p, p, {
        account: p.account,
        memberGroupId: p.memberGroupId,
        branchId: p.branchId,
        priceOverrideReason: input.priceOverrideReason,
        discountReason: input.discountReason,
        stackReason: p.stacked ? input.overlapReason : null,
      });
      // Credit first: what the payer already owed is settled before this membership.
      const creditUsed = input.useCredit && sub.price > 0 ? await this.useCredit(tx, payer, payerName, sub.id) : null;
      if (opts.creditMustCover && sub.price > 0 && (creditUsed?.onThisMembership ?? 0) < sub.price) {
        throw new AppError('CREDIT_NOT_ENOUGH', 'Your credit no longer covers this membership', HttpStatus.CONFLICT);
      }
      // Money taken at the desk with the sale: whoever pays for the membership pays what it still
      // owes; anything above that is kept as their credit.
      const pay = input.payment;
      const paymentId = pay
        ? await this.payments.recordInTx(
            tx,
            {
              payer,
              amount: pay.amount,
              method: pay.method,
              methodOther: pay.methodOther,
              reference: pay.reference,
              notes: pay.notes,
              branchId: p.branchId,
            },
            sub.price > 0 ? { mode: 'subscription', subscriptionId: sub.id } : { mode: 'none' },
            payerName,
          )
        : null;
      return { sub: paymentId || creditUsed ? await tx.subscription.findUniqueOrThrow({ where: { id: sub.id } }) : sub, paymentId, creditUsed };
    });
    const payment = paymentId ? await this.payments.get(paymentId) : null;
    return { ...presentSubscription(sub, gymToday()), discounts: presentPricing(p.pricing), payment, creditUsed };
  }

  /** Spends the payer's credit: older debts first, then the new membership `newId`. */
  private async useCredit(tx: ScopedTx, payer: Payer, payerName: string, newId: string) {
    const done = await this.ledger.autoAllocate(tx, payer, undefined, newId);
    const sum = (xs: typeof done) => xs.reduce((s, a) => s + a.amount, 0);
    const onThis = sum(done.filter((a) => a.subscriptionId === newId));
    const total = sum(done);
    if (total > 0) {
      const currency = currentTenant().currency;
      await this.audit.log(
        {
          action: 'payment.credit_applied',
          entityType: payer.billingAccountId ? 'BillingAccount' : 'Member',
          entityId: payer.billingAccountId ?? payer.memberId,
          summary:
            `Applied ${formatMoney(total, currency)} of ${payerName}'s credit with a sale: ${formatMoney(onThis, currency)} to the new membership` +
            (total > onThis ? `, ${formatMoney(total - onThis, currency)} to what was already owed` : ''),
          after: { allocations: done },
        },
        tx,
      );
    }
    return {
      amount: total,
      onThisMembership: onThis,
      onAlreadyOwed: total - onThis,
      allocations: done.map(({ receiptNumber, subscriptionId, planName, amount }) => ({ receiptNumber, subscriptionId, planName, amount })),
    };
  }

  // ---------- Group sales ----------

  /**
   * Activates/renews several members of a group at once — e.g. the monthly list a group organiser
   * hands in. Members are skipped (with a reason) rather than failing the whole batch.
   * By default the group's billing account pays, if it has one.
   */
  async createForGroup(groupId: string, input: GroupInput) {
    const group = await this.prisma.db.memberGroup.findUnique({ where: { id: groupId }, include: { billingAccounts: true } });
    if (!group) throw notFound('Group');
    if (group.status !== 'ACTIVE') throw new AppError('GROUP_ARCHIVED', 'Restore this group first', HttpStatus.CONFLICT);

    const sale = await this.resolveSale(input);
    const groupAccount = group.billingAccounts.find((a) => a.isActive) ?? null;
    const account = input.billingAccountId === undefined ? groupAccount : await this.resolveAccount(input.billingAccountId);
    if (account?.groupId && account.groupId !== groupId) {
      throw new AppError('ACCOUNT_OTHER_GROUP', `${account.name} belongs to another group`, HttpStatus.BAD_REQUEST, { fieldErrors: { billingAccountId: 'Belongs to another group' } });
    }
    this.assertNotBoth(input);
    if (input.invoice && !account) {
      throw new AppError('INVOICE_NEEDS_ACCOUNT', 'Invoices for a group sale go to the paying account — this sale has none', HttpStatus.BAD_REQUEST, {
        fieldErrors: { invoice: 'No billing account' },
      });
    }
    const offerPrice = sale.option.salePrice ?? sale.option.basePrice;
    this.assertOverrideAllowed(input.price !== undefined && input.price !== offerPrice, input.priceOverrideReason);
    const candidates = await this.discounts.loadCandidates({
      discountIds: input.discountIds,
      promotionCode: input.promotionCode,
      groupDefaultDiscountId: group.defaultDiscountId,
      automatic: input.applyAutomaticDiscounts,
    });
    const groupSize = await this.discounts.groupSize(groupId);

    const current = await this.prisma.db.groupMember.findMany({ where: { groupId, leftAt: null }, select: { memberId: true } });
    const inGroup = new Set(current.map((r) => r.memberId));
    const ids = input.memberIds ?? [...inGroup];
    const members = await this.prisma.db.member.findMany({ where: { id: { in: ids } }, include: MEMBER_SUBS });
    const byId = new Map(members.map((m) => [m.id, m]));
    const redemptions = await this.discounts.memberRedemptions(ids, candidates);

    // allowStacking is the old spelling of STACK.
    const onOverlap: OverlapResolution | undefined = input.onOverlap ?? (input.allowStacking ? 'STACK' : undefined);
    const stackReason = input.overlapReason ?? `Group sale for ${group.name} with stacking allowed`;
    type Planned = { member: MemberWithSubs; c: Computed };
    const planned: Planned[] = [];
    const skipped: { memberId: string; fullName: string | null; reason: string; message: string }[] = [];
    for (const id of ids) {
      const m = byId.get(id);
      const skip = (reason: string, message: string) => skipped.push({ memberId: id, fullName: m?.fullName ?? null, reason, message });
      if (!m) { skip('NOT_FOUND', 'Member not found'); continue; }
      if (m.mergedIntoId) { skip('MERGED', 'Merged into another member'); continue; }
      if (m.archivedAt) { skip('ARCHIVED', 'Member is archived'); continue; }
      if (!inGroup.has(id)) { skip('NOT_IN_GROUP', `Not currently in ${group.name}`); continue; }
      const c = this.compute(m, sale, input, { candidates, memberGroupId: groupId, groupSize, redemptions: redemptions.get(id) ?? new Map() }, onOverlap);
      const failed = this.explicitFailure(c);
      if (failed) { skip('DISCOUNT_NOT_ELIGIBLE', failed.message); continue; }
      // Guards against running the same monthly list twice.
      const today = gymToday();
      const groupSaleSinceToday = m.subscriptions.some((s) => s.status !== 'CANCELLED' && s.memberGroupId === groupId && fromDbDate(s.startDate) >= today);
      if (onOverlap !== 'STACK' && (c.hasUpcoming || groupSaleSinceToday)) {
        skip('ALREADY_RENEWED', 'Already has a membership through this group starting today or later — already renewed?');
        continue;
      }
      if (!onOverlap && c.overlapsWith.length) {
        skip('OVERLAP', `Overlaps ${c.overlapsWith[0].planName} (${c.overlapsWith[0].startDate} → ${c.overlapsWith[0].endDate})`);
        continue;
      }
      const blocked = c.replaces.find((r) => r.problem);
      if (blocked) { skip('REPLACE_NOT_POSSIBLE', blocked.problem!); continue; }
      if (input.startMode === 'CUSTOM') this.assertStartNotTooOld(input, c.startDate);
      planned.push({ member: m, c });
    }

    // Doubling up or shortening memberships for anyone in the batch is a date adjustment.
    if (onOverlap && planned.some((p) => p.c.overlapsWith.length)) this.assertMayResolve(onOverlap);

    const row = (p: Planned, subscriptionId?: string) => ({
      memberId: p.member.id,
      memberNumber: p.member.memberNumber,
      fullName: p.member.fullName,
      ...(subscriptionId ? { subscriptionId } : {}),
      kind: p.c.kind,
      startDate: p.c.startDate,
      endDate: p.c.endDate,
      listPrice: p.c.listPrice,
      discountAmount: p.c.discountAmount,
      price: p.c.price,
      discounts: p.c.pricing.applied.map((l) => l.label),
      stacked: p.c.stacked,
      replaces: p.c.replaces.map((r) => ({ id: r.id, planName: r.planName, endDate: r.endDate, newEndDate: r.newEndDate, unusedValue: r.unusedValue })),
    });
    const result = {
      dryRun: input.dryRun,
      group: { id: group.id, name: group.name },
      plan: { id: sale.plan.id, name: sale.plan.name },
      priceOption: { id: sale.option.id, label: sale.option.label, pricingKind: sale.option.pricingKind },
      billingAccount: account ? { id: account.id, name: account.name, payerType: account.payerType } : null,
      totals: { count: planned.length, amount: planned.reduce((sum, p) => sum + p.c.price, 0), skipped: skipped.length },
      skipped,
    };
    if (input.dryRun) return { ...result, created: [], wouldCreate: planned.map((p) => row(p)), invoice: null };
    if (!planned.length) return { ...result, created: [], wouldCreate: [], invoice: null };

    let invoiceId: string | null = null;
    const created = await this.prisma.db.$transaction(
      async (tx) => {
        const out: ReturnType<typeof row>[] = [];
        for (const p of planned) {
          await this.applyReplacements(tx, p.member, sale, p.c);
          const sub = await this.insert(tx, p.member, sale, p.c, {
            account,
            memberGroupId: groupId,
            branchId: p.member.branchId,
            priceOverrideReason: input.priceOverrideReason,
            discountReason: input.discountReason,
            stackReason: p.c.stacked ? stackReason : null,
          });
          out.push(row(p, sub.id));
        }
        await this.audit.log(
          {
            action: 'group.subscriptions_created',
            entityType: 'MemberGroup',
            entityId: groupId,
            summary: `${sale.plan.name} (${sale.option.label}) for ${out.length} member${out.length === 1 ? '' : 's'} of "${group.name}"${account ? ` — paid by ${account.name}` : ''}`,
            after: { subscriptionIds: out.map((o) => o.subscriptionId), total: result.totals.amount, skipped: skipped.length },
          },
          tx,
        );
        if (input.invoice && account) {
          invoiceId = (await this.invoices.createInTx(tx, { billingAccountId: account.id }, account.name, out.map((o) => o.subscriptionId!), input.invoice)).id;
        }
        return out;
      },
      { timeout: 30_000 },
    );
    return { ...result, created, wouldCreate: [], invoice: invoiceId ? await this.invoices.get(invoiceId) : null };
  }

  // ---------- Reading ----------

  /**
   * Members with overlapping live memberships, so the gym can clean them up (cancel, adjust or
   * mark them as stacked). Read-only. Pairs where either side was stacked on purpose are left out
   * unless asked for. Raw SQL for the self-join: explicit tenant filter.
   */
  async overlapReport(q: z.infer<typeof membershipOverlapQuerySchema>) {
    const tenant = currentTenant();
    const today = gymToday();
    const pairs = await this.prisma.system.$queryRaw<{ a: string; b: string }[]>(Prisma.sql`
      SELECT a.id AS a, b.id AS b
      FROM subscriptions a
      JOIN subscriptions b ON b."tenantId" = a."tenantId" AND b."memberId" = a."memberId" AND a.id < b.id
      WHERE a."tenantId" = ${tenant.id}::uuid
        AND a.status <> 'CANCELLED' AND b.status <> 'CANCELLED'
        AND a."startDate" <= b."endDate" AND b."startDate" <= a."endDate"
        ${q.includeStacked ? Prisma.empty : Prisma.sql`AND NOT a."isStacked" AND NOT b."isStacked"`}
        ${q.currentOnly ? Prisma.sql`AND LEAST(a."endDate", b."endDate") >= ${toDbDate(today)}` : Prisma.empty}
    `);
    const ids = [...new Set(pairs.flatMap((p) => [p.a, p.b]))];
    const subs = await this.prisma.db.subscription.findMany({
      where: { id: { in: ids } },
      include: { member: { select: { id: true, fullName: true, memberNumber: true, phone: true, archivedAt: true } } },
    });
    const byId = new Map(subs.map((s) => [s.id, s]));
    const side = (s: (typeof subs)[number]) => ({
      id: s.id,
      planName: s.planName,
      priceOptionName: s.priceOptionName,
      startDate: fromDbDate(s.startDate),
      endDate: fromDbDate(s.endDate),
      status: s.status,
      isStacked: s.isStacked,
      payer: s.billingAccountId ? ('ACCOUNT' as const) : ('MEMBER' as const),
    });
    const byMember = new Map<string, { member: (typeof subs)[number]['member']; overlaps: ReturnType<typeof overlapOf>[] }>();
    const overlapOf = (x: (typeof subs)[number], y: (typeof subs)[number]) => {
      const [first, second] = fromDbDate(x.startDate) <= fromDbDate(y.startDate) ? [x, y] : [y, x];
      const from = fromDbDate(second.startDate);
      const to = [fromDbDate(x.endDate), fromDbDate(y.endDate)].sort()[0];
      return { first: side(first), second: side(second), from, to, days: diffDays(from, to) + 1, current: to >= today };
    };
    for (const p of pairs) {
      const x = byId.get(p.a);
      const y = byId.get(p.b);
      if (!x || !y) continue;
      const entry = byMember.get(x.memberId) ?? { member: x.member, overlaps: [] };
      entry.overlaps.push(overlapOf(x, y));
      byMember.set(x.memberId, entry);
    }
    const items = [...byMember.values()]
      .map((e) => ({ ...e, overlaps: e.overlaps.sort((a, b) => (a.to < b.to ? 1 : -1)) }))
      .sort((a, b) => (a.overlaps[0].to < b.overlaps[0].to ? 1 : -1));
    return { members: items.length, pairs: pairs.length, items };
  }

  async get(id: string) {
    const sub = await this.prisma.db.subscription.findUnique({
      where: { id },
      include: {
        freezes: { orderBy: { startDate: 'desc' } },
        adjustments: { orderBy: { createdAt: 'desc' } },
        discounts: { orderBy: { createdAt: 'asc' } },
        allocations: {
          include: { refundAllocations: true, payment: { select: { id: true, receiptNumber: true, paidAt: true, method: true, status: true } } },
          orderBy: { createdAt: 'asc' },
        },
        member: { select: { id: true, memberNumber: true, fullName: true } },
        billingAccount: { select: { id: true, name: true, payerType: true } },
        memberGroup: { select: { id: true, name: true } },
        branch: { select: { id: true, name: true } },
      },
    });
    if (!sub) throw notFound('Membership');
    const today = gymToday();
    const { freezes, adjustments, discounts, allocations, member, billingAccount, memberGroup, branch } = sub;
    return {
      ...presentSubscription({ ...sub, freezes: freezes.filter((f) => f.status === 'ACTIVE') }, today),
      freezes: freezes.map((f) => presentFreeze(f, today)),
      /** Price reductions as sold (snapshot): sale price, staff-picked, group default, promotion. */
      discountLines: discounts.map((l) => ({
        id: l.id,
        label: l.label,
        discountId: l.discountId,
        promotionId: l.promotionId,
        valueType: l.valueType,
        appliedValue: l.valueType === 'PERCENT' ? l.appliedValue / 100 : l.appliedValue,
        amount: l.discountAmount,
        reason: l.reason,
        approvedById: l.approvedById,
      })),
      /** Payments towards this membership (reversed ones are listed but do not count). */
      payments: allocations.map((a) => {
        const refunded = a.refundAllocations.reduce((n, x) => n + x.amount, 0);
        return { ...a.payment, allocated: a.amount, refunded, counts: a.payment.status === 'COMPLETED' ? a.amount - refunded : 0 };
      }),
      adjustments: adjustments.map((a) => ({
        id: a.id,
        type: a.adjustmentType,
        previousStartDate: fromDbDate(a.previousStartDate),
        previousEndDate: fromDbDate(a.previousEndDate),
        newStartDate: fromDbDate(a.newStartDate),
        newEndDate: fromDbDate(a.newEndDate),
        reason: a.reason,
        adjustedById: a.adjustedById,
        createdAt: a.createdAt,
      })),
      member,
      billingAccount,
      memberGroup,
      branch,
    };
  }

  // ---------- Date changes ----------

  async load(id: string) {
    const sub = await this.prisma.db.subscription.findUnique({ where: { id }, include: { member: { select: { fullName: true } } } });
    if (!sub) throw notFound('Membership');
    return sub;
  }

  /**
   * When a membership now ends later (extend, adjust, freeze), the memberships queued after it are
   * pushed back by as many days as they now overlap, one after another, so the queue never
   * overlaps and gaps between them are kept. Stacked memberships and ones already started stay put.
   * Ending earlier never pulls them forward. Returns what moved.
   */
  async pushQueued(tx: ScopedTx, sub: Pick<Subscription, 'id' | 'memberId' | 'planName'>, oldEnd: CalendarDate, newEnd: CalendarDate) {
    if (newEnd <= oldEnd) return [];
    const today = gymToday();
    const after = oldEnd > today ? oldEnd : today;
    const queued = await tx.subscription.findMany({
      where: { memberId: sub.memberId, id: { not: sub.id }, status: { not: 'CANCELLED' }, isStacked: false, startDate: { gt: toDbDate(after) } },
      orderBy: { startDate: 'asc' },
    });
    const moved: { id: string; planName: string; days: number; startDate: CalendarDate; endDate: CalendarDate }[] = [];
    let cursor = newEnd;
    for (const q of queued) {
      const qs = fromDbDate(q.startDate);
      const qe = fromDbDate(q.endDate);
      if (qs > cursor) {
        if (qe > cursor) cursor = qe;
        continue;
      }
      const days = diffDays(qs, cursor) + 1;
      const startDate = addDays(qs, days);
      const endDate = addDays(qe, days);
      await tx.subscription.update({ where: { id: q.id }, data: { startDate: toDbDate(startDate), endDate: toDbDate(endDate) } });
      // Freezes planned on it move with it.
      const freezes = await tx.memberFreeze.findMany({ where: { subscriptionId: q.id, status: 'ACTIVE' } });
      for (const f of freezes) {
        await tx.memberFreeze.update({
          where: { id: f.id },
          data: { startDate: toDbDate(addDays(fromDbDate(f.startDate), days)), endDate: f.endDate ? toDbDate(addDays(fromDbDate(f.endDate), days)) : null },
        });
      }
      await this.recordAdjustment(tx, q, 'CORRECT', { startDate: toDbDate(startDate), endDate: toDbDate(endDate) }, `Moved ${days} days: ${sub.planName} now ends ${newEnd}`);
      moved.push({ id: q.id, planName: q.planName, days, startDate, endDate });
      cursor = endDate;
    }
    if (moved.length) {
      await this.audit.log(
        {
          action: 'subscription.queue_moved',
          entityType: 'Member',
          entityId: sub.memberId,
          summary: `Moved ${moved.map((m) => `${m.planName} to ${m.startDate} → ${m.endDate}`).join(', ')} because ${sub.planName} now ends ${newEnd}`,
          after: { moved },
        },
        tx,
      );
    }
    return moved;
  }

  /** Records a date change in subscription_adjustments. */
  async recordAdjustment(
    tx: ScopedTx,
    sub: Pick<Subscription, 'id' | 'startDate' | 'endDate'>,
    type: AdjustmentType,
    next: { startDate: Date; endDate: Date },
    reason: string,
  ) {
    await tx.subscriptionAdjustment.create({
      data: {
        tenantId: currentTenant().id,
        subscriptionId: sub.id,
        adjustmentType: type,
        previousStartDate: sub.startDate,
        previousEndDate: sub.endDate,
        newStartDate: next.startDate,
        newEndDate: next.endDate,
        reason,
        adjustedById: ctx().userId ?? null,
      },
    });
  }

  async save(
    sub: Subscription & { member: { fullName: string } },
    data: Partial<Subscription>,
    audit: { action: string; summary: string; reason?: string | null; adjustment?: AdjustmentType },
    tx?: ScopedTx,
  ) {
    const run = async (t: ScopedTx) => {
      const updated = await t.subscription.update({ where: { id: sub.id }, data, include: ACTIVE_FREEZES });
      if (audit.adjustment) await this.recordAdjustment(t, sub, audit.adjustment, updated, audit.reason ?? audit.summary);
      if (updated.status !== 'CANCELLED') await this.pushQueued(t, updated, fromDbDate(sub.endDate), fromDbDate(updated.endDate));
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
    if (sub.pricingKind === 'DAY_PASS') {
      throw new AppError('DAY_PASS', 'A day pass lasts one day and cannot be extended — use adjust to move it to another day, or sell a longer option');
    }
    const endDate = addDays(fromDbDate(sub.endDate), input.days);
    return this.save(
      sub,
      { endDate: toDbDate(endDate) },
      { action: 'subscription.extended', summary: `Extended by ${input.days} days to ${endDate}`, reason: input.reason, adjustment: 'EXTEND' },
    );
  }

  /**
   * Hand-edited dates may not land on another live membership (409 OVERLAP, same body as a sale).
   * Left out: stacked memberships (on purpose), this one if it is stacked, and memberships queued
   * after it (they are pushed back instead, see pushQueued).
   */
  private async assertNoAdjustOverlap(sub: Subscription, startDate: CalendarDate, endDate: CalendarDate) {
    if (sub.isStacked) return;
    const oldEnd = fromDbDate(sub.endDate);
    const today = gymToday();
    const queuedAfter = oldEnd > today ? oldEnd : today;
    const others = await this.prisma.db.subscription.findMany({
      where: {
        memberId: sub.memberId,
        id: { not: sub.id },
        status: { not: 'CANCELLED' },
        isStacked: false,
        startDate: { lte: toDbDate(endDate) },
        endDate: { gte: toDbDate(startDate) },
      },
      orderBy: { startDate: 'asc' },
    });
    const overlapsWith = others
      .filter((o) => !(endDate > oldEnd && fromDbDate(o.startDate) > queuedAfter))
      .map((o) => ({ id: o.id, planName: o.planName, startDate: fromDbDate(o.startDate), endDate: fromDbDate(o.endDate) }));
    if (!overlapsWith.length) return;
    const first = overlapsWith[0];
    throw new AppError(
      'OVERLAP',
      `These dates overlap ${first.planName} (${first.startDate} → ${first.endDate}). Change that membership first, or pick dates that do not overlap.`,
      HttpStatus.CONFLICT,
      { overlapsWith },
    );
  }

  async adjust(id: string, input: z.infer<typeof adjustSubscriptionSchema>) {
    const sub = await this.load(id);
    if (sub.status === 'CANCELLED') throw new AppError('CANCELLED', 'A cancelled membership cannot be changed');
    const oldStart = fromDbDate(sub.startDate);
    const oldEnd = fromDbDate(sub.endDate);
    if (sub.pricingKind === 'DAY_PASS') {
      // A day pass has a single day: sending just the new date moves it there.
      const day = input.startDate ?? input.endDate;
      if (input.startDate && input.endDate !== input.startDate) {
        throw new AppError('DAY_PASS', 'A day pass starts and ends on the same day — send just the new date as endDate, or the same date in both', 400, {
          fieldErrors: { endDate: 'Must equal the start date' },
        });
      }
      if (day === oldStart) {
        const same = await this.prisma.db.subscription.findUniqueOrThrow({ where: { id }, include: ACTIVE_FREEZES });
        return presentSubscription(same, gymToday());
      }
      await this.assertNoAdjustOverlap(sub, day, day);
      return this.save(
        sub,
        { startDate: toDbDate(day), endDate: toDbDate(day) },
        { action: 'subscription.dates_adjusted', summary: `Moved day pass from ${oldStart} to ${day}`, reason: input.reason, adjustment: 'CORRECT' },
      );
    }
    const startDate = input.startDate ?? oldStart;
    if (input.endDate < startDate) {
      throw new AppError('VALIDATION_FAILED', 'End date must be on or after the start date', 400, { fieldErrors: { endDate: 'Before start date' } });
    }
    await this.assertNoAdjustOverlap(sub, startDate, input.endDate);
    const type: AdjustmentType = startDate !== oldStart ? 'CORRECT' : input.endDate > oldEnd ? 'EXTEND' : input.endDate < oldEnd ? 'SHORTEN' : 'CORRECT';
    return this.save(
      sub,
      { startDate: toDbDate(startDate), endDate: toDbDate(input.endDate) },
      { action: 'subscription.dates_adjusted', summary: `Dates changed to ${startDate} → ${input.endDate}`, reason: input.reason, adjustment: type },
    );
  }

  async cancel(id: string, reason: string) {
    const sub = await this.load(id);
    if (sub.status === 'CANCELLED') throw new AppError('CANCELLED', 'This membership is already cancelled');
    // Money paid towards it becomes the payer's credit (to refund or put towards another
    // membership); uses of discounts/promotions are given back. All in one transaction.
    return this.prisma.db.$transaction(async (tx) => {
      const money = await this.ledger.release(tx, id);
      // Checked after release() holds the membership's row lock, so invoicing can't race it.
      const onInvoice = await tx.invoiceLine.findFirst({ where: { subscriptionId: id, active: true }, include: { invoice: true } });
      if (onInvoice) {
        const inv = onInvoice.invoice;
        throw new AppError(
          'ON_INVOICE',
          inv.status === 'DRAFT'
            ? 'This membership is on a draft invoice — remove it from the draft first'
            : `This membership is billed on ${inv.invoiceNumber} — void the invoice first (then issue a new one without it)`,
          HttpStatus.CONFLICT,
          { invoiceId: inv.id, invoiceNumber: inv.invoiceNumber },
        );
      }
      const uses = await this.discounts.releaseUsage(tx, id);
      const credit = money ? ` (${formatMoney(money, sub.currency)} moved to ${sub.billingAccountId ? 'account' : 'member'} credit)` : '';
      const note = uses ? ` (${uses} discount use${uses === 1 ? '' : 's'} released)` : '';
      const done = await this.save(sub, { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason }, { action: 'subscription.cancelled', summary: `Cancelled membership${credit}${note}`, reason }, tx);
      return { ...done, creditReleased: money };
    });
  }
}
