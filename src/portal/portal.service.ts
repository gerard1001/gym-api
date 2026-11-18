import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import {
  addDays,
  createSubscriptionSchema,
  MEMBER_START_AHEAD_DAYS,
  dateInTimezone,
  formatMoney,
  type GymPaymentDetails,
  type portalClaimSchema,
  type portalCreditRenewSchema,
  type portalPreviewSchema,
} from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { currentTenant, gymToday } from '../common/request-context';
import { memberBalances, presentSubscription, SUBS_FOR_SUMMARY, summarize } from '../members/membership.util';
import { presentPricing } from '../discounts/pricing';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { signedMediaUrl } from '../files/signed-media';
import { SaasService } from '../saas/saas.service';
import { STAFF_PUSH } from '../push/push-text';
import { PushService } from '../push/push.service';
import { PaymentsService } from '../payments/payments.service';

/** At most this many claims waiting at once per member. */
const MAX_PENDING = 3;
/** A payment older than this can't be claimed online. */
const MAX_CLAIM_AGE_DAYS = 30;

/**
 * What a member sees and does on their own page (opened from a personal link, no account).
 * Runs in the member's gym context, with no staff user. Shows only the member's own data.
 */
@Injectable()
export class PortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly subscriptions: SubscriptionsService,
    private readonly saas: SaasService,
    private readonly push: PushService,
    private readonly payments: PaymentsService,
  ) {}

  /** The member's own credit (portal sales are always paid by the member, never an account). */
  private credit(memberId: string, price: number) {
    return this.payments.creditOutlook({ memberId }, price);
  }

  private async paymentDetails() {
    const t = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: currentTenant().id }, select: { paymentDetails: true } });
    return (t.paymentDetails as GymPaymentDetails | null) ?? null;
  }

  private presentClaim(c: Prisma.PaymentClaimGetPayload<object>, plans: Map<string, string>) {
    return {
      id: c.id,
      kind: c.kind as 'RENEW' | 'BALANCE',
      planName: c.planId ? (plans.get(c.planId) ?? null) : null,
      /** The start date they chose; null = after their current membership. */
      startDate: fromDbDate(c.startDate),
      amount: c.amount,
      expectedAmount: c.expectedAmount,
      creditToUse: c.creditToUse,
      method: c.method,
      reference: c.reference,
      payerPhone: c.payerPhone,
      payerName: c.payerName,
      paidAt: c.paidAt,
      status: c.status,
      rejectReason: c.rejectReason,
      createdAt: c.createdAt,
    };
  }

  async me(memberId: string, linkExpiresAt: Date) {
    const tenant = currentTenant();
    const today = gymToday();
    const [m, gym, details] = await Promise.all([
      this.prisma.db.member.findUniqueOrThrow({
        where: { id: memberId },
        include: { subscriptions: { ...SUBS_FOR_SUMMARY, take: 20 } },
      }),
      this.prisma.system.tenant.findUniqueOrThrow({ where: { id: tenant.id }, select: { name: true, phone: true, email: true, address: true, logoPath: true, coverImagePath: true, brandColor: true } }),
      this.paymentDetails(),
    ]);
    const [balances, payments, claims, credit] = await Promise.all([
      memberBalances(this.prisma.db, tenant.id, [memberId]),
      this.prisma.db.payment.findMany({
        where: { memberId, status: 'COMPLETED' },
        orderBy: { paidAt: 'desc' },
        take: 5,
        select: { receiptNumber: true, amount: true, method: true, paidAt: true },
      }),
      this.prisma.db.paymentClaim.findMany({ where: { memberId }, orderBy: { createdAt: 'desc' }, take: 10 }),
      this.credit(memberId, 0),
    ]);
    const plans = await this.planNames(claims.map((c) => c.planId));
    const s = summarize(m.subscriptions, today, tenant.expiringSoonDays);
    const balance = balances.get(memberId) ?? 0;
    return {
      gym: {
        name: gym.name,
        phone: gym.phone,
        email: gym.email,
        address: gym.address,
        currency: tenant.currency,
        // Branded member page (works for gyms not listed publicly too: short-lived signed links).
        logoUrl: gym.logoPath ? signedMediaUrl(gym.logoPath) : null,
        coverUrl: gym.coverImagePath ? signedMediaUrl(gym.coverImagePath) : null,
        brandColor: gym.brandColor,
      },
      member: { fullName: m.fullName, memberNumber: m.memberNumber, phone: m.phone, archived: !!m.archivedAt },
      membership: { status: s.status, validUntil: s.validUntil, daysLeft: s.daysLeft, currentPlan: s.currentPlan },
      memberships: m.subscriptions
        .filter((x) => x.status !== 'CANCELLED')
        .slice(0, 5)
        .map((x) => {
          const p = presentSubscription(x, today);
          return { planName: p.planName, priceOptionName: p.priceOptionName, startDate: p.startDate, endDate: p.endDate, state: p.state, price: p.price, amountPaid: p.amountPaid, balance: p.balance };
        }),
      /** What they owe on their own memberships (positive = owes). */
      balance: Math.max(0, balance),
      /** Money the gym holds for them, used on their next membership (after what they owe). */
      credit: { available: credit.available },
      payments: payments.map((p) => ({ ...p, paidOn: dateInTimezone(p.paidAt, tenant.timezone) })),
      claims: claims.map((c) => this.presentClaim(c, plans)),
      /** How to pay the gym; null when the gym does not take payments this way. */
      payTo: details?.enabled ? details : null,
      /** "I paid" is possible: payment details on, member not archived, fewer than 3 waiting. */
      canClaim: !!details?.enabled && !m.archivedAt && claims.filter((c) => c.status === 'PENDING').length < MAX_PENDING,
      linkExpiresAt,
    };
  }

  private async planNames(ids: (string | null)[]) {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const rows = unique.length ? await this.prisma.db.membershipPlan.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } }) : [];
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  /** Plans the gym offers publicly, with their price options. */
  async plans() {
    const rows = await this.prisma.db.membershipPlan.findMany({
      where: { status: 'ACTIVE', isPublic: true },
      orderBy: { price: 'asc' },
      include: { priceOptions: { where: { status: 'ACTIVE' }, orderBy: [{ sortOrder: 'asc' }, { basePrice: 'asc' }] } },
    });
    return rows.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      benefits: p.benefits,
      options: p.priceOptions.map((o) => ({
        id: o.id,
        label: o.label,
        pricingKind: o.pricingKind,
        durationValue: o.durationValue,
        durationUnit: o.durationUnit,
        visitLimit: o.visitLimit,
        price: o.salePrice ?? o.basePrice,
        basePrice: o.basePrice,
        onSale: o.salePrice != null && o.salePrice < o.basePrice,
        isDefault: o.isDefault,
      })),
    }));
  }

  /** The plan or option the member picked, if it is offered publicly. */
  private async assertPublic(input: { planId?: string; priceOptionId?: string }) {
    const option = input.priceOptionId ? await this.prisma.db.planPriceOption.findUnique({ where: { id: input.priceOptionId }, include: { plan: true } }) : null;
    const plan = option?.plan ?? (input.planId ? await this.prisma.db.membershipPlan.findUnique({ where: { id: input.planId } }) : null);
    if (!plan || !plan.isPublic || plan.status !== 'ACTIVE' || (option && option.status !== 'ACTIVE') || (input.planId && plan.id !== input.planId)) {
      throw new AppError('PLAN_NOT_AVAILABLE', 'This plan is not available online — ask at the desk', HttpStatus.BAD_REQUEST, { fieldErrors: { planId: 'Not available' } });
    }
  }

  /**
   * Price and dates of a renewal. Without a start date: as the desk would sell it (and never on top
   * of a membership they have: it moves after it). With one: that day, from today up to 90 days
   * ahead, and the whole range must be free — a member cannot stack or replace memberships.
   */
  async preview(memberId: string, input: z.infer<typeof portalPreviewSchema>) {
    const { p, latest } = await this.salePreview(memberId, input);
    return {
      planName: p.plan.name,
      option: { id: p.option.id, label: p.option.label, pricingKind: p.option.pricingKind },
      startDate: p.startDate,
      endDate: p.endDate,
      listPrice: p.listPrice,
      discountAmount: p.discountAmount,
      price: p.price,
      discounts: presentPricing(p.pricing),
      takenRanges: p.takenRanges,
      firstFreeDate: p.firstFreeDate,
      latestStartDate: latest,
      credit: await this.credit(memberId, p.price),
    };
  }

  /** The sale a member may buy themselves (as the preview checks it), in sale-schema form. */
  private saleInput(input: z.infer<typeof portalPreviewSchema>, extra: { useCredit?: boolean } = {}) {
    return createSubscriptionSchema.parse({
      planId: input.planId,
      priceOptionId: input.priceOptionId,
      promotionCode: input.promotionCode || undefined,
      ...(input.startDate ? { startMode: 'CUSTOM', startDate: input.startDate } : { onOverlap: 'START_AFTER' }),
      ...extra,
    });
  }

  private async salePreview(memberId: string, input: z.infer<typeof portalPreviewSchema>) {
    await this.assertPublic(input);
    const today = gymToday();
    const latest = addDays(today, MEMBER_START_AHEAD_DAYS);
    const bad = (message: string) => new AppError('VALIDATION_FAILED', message, 400, { fieldErrors: { startDate: message } });
    if (input.startDate && input.startDate < today) throw bad('Choose today or a later day');
    if (input.startDate && input.startDate > latest) throw bad(`Choose a day within ${MEMBER_START_AHEAD_DAYS} days`);
    const p = await this.subscriptions.preview(memberId, this.saleInput(input));
    if (p.overlapsWith.length) {
      const o = p.overlapsWith[0];
      throw new AppError('OVERLAP', `These dates overlap your ${o.planName} (${o.startDate} → ${o.endDate}) — choose a start after it`, HttpStatus.CONFLICT, {
        overlapsWith: p.overlapsWith,
        firstFreeDate: p.firstFreeDate,
        fieldErrors: { startDate: 'Overlaps another membership' },
      });
    }
    return { p, latest };
  }

  /**
   * The member's credit pays the whole membership: made at once (the money is already at the
   * gym). What they already owe is settled first; all or nothing.
   */
  async renewWithCredit(memberId: string, input: z.infer<typeof portalCreditRenewSchema>) {
    if (await this.saas.isPaused('member_page')) throw new AppError('CLAIMS_OFF', 'Online renewals are paused — please see the desk', HttpStatus.CONFLICT);
    const { p } = await this.salePreview(memberId, input);
    if (p.price === 0) throw new AppError('NOTHING_TO_PAY', 'This membership is free — ask at the desk', HttpStatus.CONFLICT);
    if (p.price !== input.expectedPrice) {
      throw new AppError('PRICE_CHANGED', `The price is now ${formatMoney(p.price, currentTenant().currency)}`, HttpStatus.CONFLICT, { price: p.price });
    }
    const short = async () => {
      const credit = await this.credit(memberId, p.price);
      return new AppError('CREDIT_NOT_ENOUGH', 'Your credit does not cover this membership', HttpStatus.CONFLICT, { credit });
    };
    if ((await this.credit(memberId, p.price)).toThis < p.price) throw await short();
    try {
      const sale = await this.subscriptions.create(memberId, this.saleInput(input, { useCredit: true }), { creditMustCover: true });
      return {
        membership: { id: sale.id, planName: sale.planName, priceOptionName: sale.priceOptionName, startDate: sale.startDate, endDate: sale.endDate, price: sale.price, amountPaid: sale.amountPaid, balance: sale.balance },
        creditUsed: sale.creditUsed!,
        creditLeft: (await this.credit(memberId, 0)).available,
      };
    } catch (e) {
      if (e instanceof AppError && (e.getResponse() as { code?: string }).code === 'CREDIT_NOT_ENOUGH') throw await short();
      throw e;
    }
  }

  /** "I paid": recorded for staff to check and confirm. */
  async claim(memberId: string, input: z.infer<typeof portalClaimSchema>) {
    // A read-only gym (unpaid GymPin plan) takes payments at the desk only.
    if (await this.saas.isPaused('member_page')) throw new AppError('CLAIMS_OFF', 'Online payments are paused — please pay at the desk', HttpStatus.CONFLICT);
    const details = await this.paymentDetails();
    if (!details?.enabled) throw new AppError('CLAIMS_OFF', 'This gym does not take payments this way — pay at the desk', HttpStatus.CONFLICT);
    const m = await this.prisma.db.member.findUniqueOrThrow({ where: { id: memberId }, select: { fullName: true, archivedAt: true } });
    if (m.archivedAt) throw new AppError('MEMBER_ARCHIVED', 'Please contact the gym', HttpStatus.CONFLICT);
    const pending = await this.prisma.db.paymentClaim.count({ where: { memberId, status: 'PENDING' } });
    if (pending >= MAX_PENDING) throw new AppError('TOO_MANY_PENDING', 'You already have payments waiting for the gym to confirm', HttpStatus.CONFLICT);
    const paidAt = new Date(input.paidAt);
    if (paidAt.getTime() > Date.now() + 5 * 60_000) throw new AppError('VALIDATION_FAILED', 'That time is in the future', 400, { fieldErrors: { paidAt: 'In the future' } });
    if (paidAt.getTime() < Date.now() - MAX_CLAIM_AGE_DAYS * 86_400_000) {
      throw new AppError('VALIDATION_FAILED', `Payments older than ${MAX_CLAIM_AGE_DAYS} days must be sorted out at the desk`, 400, { fieldErrors: { paidAt: 'Too old' } });
    }
    if (input.reference) {
      // The same transaction already recorded as a payment at the desk.
      const recorded = await this.prisma.db.payment.findFirst({ where: { method: input.method, reference: { equals: input.reference, mode: 'insensitive' }, status: 'COMPLETED' } });
      if (recorded) throw new AppError('DUPLICATE_REFERENCE', 'This transaction ID is already recorded', HttpStatus.CONFLICT, { fieldErrors: { reference: 'Already recorded' } });
    } else {
      // No ID to make it unique: refuse the same transfer sent twice (same amount, number, about the same time).
      const again = await this.prisma.db.paymentClaim.findFirst({
        where: {
          memberId,
          method: input.method,
          amount: input.amount,
          payerPhone: input.payerPhone,
          status: { in: ['PENDING', 'CONFIRMED'] },
          paidAt: { gte: new Date(paidAt.getTime() - 5 * 60_000), lte: new Date(paidAt.getTime() + 5 * 60_000) },
        },
      });
      if (again) throw new AppError('DUPLICATE_CLAIM', 'You already sent this payment', HttpStatus.CONFLICT, { fieldErrors: { paidAt: 'Already sent' } });
    }

    let expectedAmount: number | null = null;
    let creditToUse: number | null = null;
    let planId: string | null = null;
    if (input.kind === 'RENEW') {
      const p = await this.preview(memberId, input);
      expectedAmount = p.price;
      if (input.useCredit) {
        if (p.credit.toThis <= 0) throw new AppError('NO_CREDIT', 'You have no credit to use on this membership', HttpStatus.CONFLICT, { fieldErrors: { useCredit: 'No credit' } });
        if (p.credit.toThis >= p.price) throw new AppError('CREDIT_COVERS_ALL', 'Your credit covers this membership — no payment needed', HttpStatus.CONFLICT, { credit: p.credit });
        creditToUse = p.credit.toThis;
        expectedAmount = p.price - p.credit.toThis;
      }
      planId = input.planId ?? (await this.prisma.db.planPriceOption.findUniqueOrThrow({ where: { id: input.priceOptionId! } })).planId;
    } else {
      const balance = (await memberBalances(this.prisma.db, currentTenant().id, [memberId])).get(memberId) ?? 0;
      if (balance <= 0) throw new AppError('NOTHING_OWED', 'You have nothing to pay right now', HttpStatus.CONFLICT);
      expectedAmount = balance;
    }
    try {
      const c = await this.prisma.db.$transaction(async (tx) => {
        const row = await tx.paymentClaim.create({
          data: {
            tenantId: currentTenant().id,
            memberId,
            kind: input.kind,
            planId,
            priceOptionId: input.priceOptionId ?? null,
            startDate: input.kind === 'RENEW' && input.startDate ? toDbDate(input.startDate) : null,
            promotionCode: input.promotionCode || null,
            expectedAmount,
            creditToUse,
            amount: input.amount,
            method: input.method,
            reference: input.reference,
            payerPhone: input.payerPhone,
            payerName: input.payerName,
            paidAt,
            note: input.note,
          },
        });
        await this.audit.log(
          { action: 'payment_claim.created', entityType: 'Member', entityId: memberId, summary: `${m.fullName} says they paid ${input.amount} by ${input.method} (${input.reference ?? `from ${input.payerPhone}`}) from their page` },
          tx,
        );
        return row;
      });
      // Staff who can confirm it get a notification in the GymPin app (never fails the claim).
      const t = currentTenant();
      void this.push.notifyStaff(t.id, 'payments.record', (l) => ({
        title: STAFF_PUSH[l].claimTitle(m.fullName),
        body: STAFF_PUSH[l].claimBody(formatMoney(input.amount, t.currency), STAFF_PUSH[l].methods[input.method]),
        data: { kind: 'claim.new', tenantId: t.id, memberId, claimId: c.id },
      }));
      return this.presentClaim(c, await this.planNames([c.planId]));
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new AppError('DUPLICATE_REFERENCE', 'This transaction ID was already sent', HttpStatus.CONFLICT, { fieldErrors: { reference: 'Already sent' } });
      }
      throw e;
    }
  }

  /** The member takes back a claim still waiting (e.g. wrong amount). */
  async cancelClaim(memberId: string, claimId: string) {
    const c = await this.prisma.db.paymentClaim.findFirst({ where: { id: claimId, memberId } });
    if (!c) throw notFound('Payment');
    if (c.status !== 'PENDING') throw new AppError('CLAIM_DECIDED', 'The gym already handled this payment', HttpStatus.CONFLICT);
    const u = await this.prisma.db.paymentClaim.update({ where: { id: claimId }, data: { status: 'CANCELLED' } });
    return this.presentClaim(u, await this.planNames([u.planId]));
  }

  /** What the gym sent this member (app, WhatsApp, SMS) in the last 90 days, newest first. */
  async messages(memberId: string) {
    const rows = await this.prisma.db.outboundMessage.findMany({
      // Handed to the provider (sentAt) counts: without delivery callbacks (no PUBLIC_API_URL) a
      // WhatsApp/SMS stays QUEUED even after Twilio took it.
      where: { memberId, status: { notIn: ['SKIPPED', 'FAILED'] }, sentAt: { not: null }, createdAt: { gte: new Date(Date.now() - 90 * 86_400_000) } },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, channel: true, kind: true, body: true, sentAt: true, createdAt: true },
    });
    return rows;
  }
}
