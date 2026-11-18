import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { PaymentClaim, Prisma } from '@prisma/client';
import type { z } from 'zod';
import {
  createPaymentSchema,
  createSubscriptionSchema,
  formatMoney,
  formatPhone,
  type claimListQuerySchema,
  type confirmClaimSchema,
  type rejectClaimSchema,
  type TemplatePlaceholder,
} from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { fromDbDate } from '../common/db-dates';
import { ctx, currentTenant, hasPermission } from '../common/request-context';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { PaymentsService } from '../payments/payments.service';
import { MessagingService } from '../messaging/messaging.service';
import { TemplatesService } from '../messaging/templates.service';
import { CLAIM_PAYMENT_NOTE } from './claim-note';

/** Claims this close in time, same method and amount, may be the same transfer. */
const SIMILAR_WINDOW_MS = 10 * 60_000;
type Similar = { id: string; method: string; amount: number; paidAt: Date };

/**
 * Staff side of "I paid": check the transaction against the MoMo / bank statement, then confirm
 * (the membership and payment are created exactly as at the desk) or reject with a reason.
 */
@Injectable()
export class PaymentClaimsService {
  private readonly log = new Logger(PaymentClaimsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly subscriptions: SubscriptionsService,
    private readonly payments: PaymentsService,
    private readonly messaging: MessagingService,
    private readonly templates: TemplatesService,
  ) {}

  /** Other waiting / confirmed claims around the same time, for the "maybe the same payment" warning. */
  private async similarPool(rows: PaymentClaim[]): Promise<Similar[]> {
    if (!rows.length) return [];
    const times = rows.map((r) => r.paidAt.getTime());
    return this.prisma.db.paymentClaim.findMany({
      where: {
        status: { in: ['PENDING', 'CONFIRMED'] },
        amount: { in: [...new Set(rows.map((r) => r.amount))] },
        paidAt: { gte: new Date(Math.min(...times) - SIMILAR_WINDOW_MS), lte: new Date(Math.max(...times) + SIMILAR_WINDOW_MS) },
      },
      select: { id: true, method: true, amount: true, paidAt: true },
    });
  }

  private similarTo(c: PaymentClaim, pool: Similar[]) {
    return pool.filter((o) => o.id !== c.id && o.method === c.method && o.amount === c.amount && Math.abs(o.paidAt.getTime() - c.paidAt.getTime()) <= SIMILAR_WINDOW_MS).map((o) => o.id);
  }

  private async present(c: PaymentClaim, extra?: { members: Map<string, { id: string; fullName: string; memberNumber: string; phone: string }>; plans: Map<string, string>; names: Map<string, string>; pool: Similar[] }) {
    const members = extra?.members ?? new Map((await this.prisma.db.member.findMany({ where: { id: c.memberId }, select: { id: true, fullName: true, memberNumber: true, phone: true } })).map((m) => [m.id, m]));
    const plans = extra?.plans ?? new Map(c.planId ? [[c.planId, (await this.prisma.db.membershipPlan.findUnique({ where: { id: c.planId } }))?.name ?? '']] : []);
    const names = extra?.names ?? (await this.names([c.decidedById]));
    const pool = extra?.pool ?? (await this.similarPool([c]));
    return {
      id: c.id,
      member: members.get(c.memberId)!,
      kind: c.kind as 'RENEW' | 'BALANCE',
      planId: c.planId,
      priceOptionId: c.priceOptionId,
      planName: c.planId ? (plans.get(c.planId) ?? null) : null,
      /** RENEW: the start date the member chose; null = after their current membership. */
      startDate: fromDbDate(c.startDate),
      promotionCode: c.promotionCode,
      /** What it cost when they claimed; compare with amount. */
      expectedAmount: c.expectedAmount,
      creditToUse: c.creditToUse,
      amount: c.amount,
      /** amount differs from expectedAmount. */
      mismatch: c.expectedAmount != null && c.expectedAmount !== c.amount,
      method: c.method,
      reference: c.reference,
      payerPhone: c.payerPhone,
      payerName: c.payerName,
      paidAt: c.paidAt,
      /** Other waiting/confirmed claims with the same method and amount within 10 minutes. */
      similarClaimIds: c.status === 'PENDING' ? this.similarTo(c, pool) : [],
      note: c.note,
      status: c.status,
      decidedBy: c.decidedById ? (names.get(c.decidedById) ?? null) : null,
      decidedAt: c.decidedAt,
      rejectReason: c.rejectReason,
      subscriptionId: c.subscriptionId,
      paymentId: c.paymentId,
      createdAt: c.createdAt,
    };
  }

  private async names(ids: (string | null)[]) {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const users = unique.length ? await this.prisma.system.user.findMany({ where: { id: { in: unique } }, select: { id: true, fullName: true } }) : [];
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  async list(q: z.infer<typeof claimListQuerySchema>) {
    const where: Prisma.PaymentClaimWhereInput = { ...(q.status === 'all' ? {} : { status: q.status }), ...(q.memberId ? { memberId: q.memberId } : {}) };
    const [rows, total, pending] = await Promise.all([
      this.prisma.db.paymentClaim.findMany({ where, orderBy: { createdAt: q.status === 'PENDING' ? 'asc' : 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.db.paymentClaim.count({ where }),
      this.prisma.db.paymentClaim.count({ where: { status: 'PENDING' } }),
    ]);
    const members = new Map(
      (await this.prisma.db.member.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.memberId))] } }, select: { id: true, fullName: true, memberNumber: true, phone: true } })).map((m) => [m.id, m]),
    );
    const planIds = [...new Set(rows.map((r) => r.planId).filter((x): x is string => !!x))];
    const plans = new Map((planIds.length ? await this.prisma.db.membershipPlan.findMany({ where: { id: { in: planIds } }, select: { id: true, name: true } }) : []).map((p) => [p.id, p.name]));
    const [names, pool] = await Promise.all([this.names(rows.map((r) => r.decidedById)), this.similarPool(rows.filter((r) => r.status === 'PENDING'))]);
    return { items: await Promise.all(rows.map((r) => this.present(r, { members, plans, names, pool }))), total, page: q.page, pageSize: q.pageSize, pending };
  }

  async get(id: string) {
    const c = await this.prisma.db.paymentClaim.findUnique({ where: { id } });
    if (!c) throw notFound('Payment claim');
    return this.present(c);
  }

  /** Tell the member (WhatsApp, else SMS); never fails the decision. */
  private async notify(c: PaymentClaim, key: 'CLAIM_CONFIRMED' | 'CLAIM_REJECTED', extra: Partial<Record<TemplatePlaceholder, string>>) {
    try {
      const language = await this.templates.languageFor(c.memberId);
      const t = await this.templates.resolve(key, undefined, language);
      if (!t) return;
      const channel = await this.messaging.pickChannel(c.memberId, t.purpose, 'WHATSAPP', true);
      if (!channel) return;
      const values = await this.templates.valuesFor(c.memberId, extra, { forBody: t.body, send: true, language });
      await this.messaging.sendToMemberInternal(c.memberId, { channel, purpose: t.purpose, ...this.templates.render(t, values, channel) }, { kind: `claim.${key === 'CLAIM_CONFIRMED' ? 'confirmed' : 'rejected'}`, idempotencyKey: `claim:${c.id}:${key}`, retryLater: true });
    } catch (e) {
      this.log.warn(`Could not tell the member about claim ${c.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Confirms: a RENEW claim sells the membership (as the desk would today) and records the payment
   * with the member's transaction ID and time; a BALANCE claim records a payment towards what they
   * owe. One staff member at a time (the claim is taken first); a failed payment cancels the sale.
   */
  async confirm(id: string, input: z.infer<typeof confirmClaimSchema>) {
    const claim = await this.prisma.db.paymentClaim.findUnique({ where: { id } });
    if (!claim) throw notFound('Payment claim');
    if (claim.status !== 'PENDING') throw new AppError('CLAIM_DECIDED', `This payment was already ${claim.status.toLowerCase()}`, HttpStatus.CONFLICT);
    if (claim.kind === 'RENEW' && !hasPermission('subscriptions.manage')) {
      throw new AppError('FORBIDDEN', 'You need permission to sell memberships to confirm a renewal', HttpStatus.FORBIDDEN);
    }
    const me = ctx().userId ?? null;
    // Take it, so a second click (or a colleague) cannot confirm it twice.
    const taken = await this.prisma.db.paymentClaim.updateMany({ where: { id, status: 'PENDING', decidedById: null }, data: { decidedById: me, decidedAt: new Date() } });
    if (!taken.count) throw new AppError('CLAIM_BUSY', 'Someone is already handling this payment', HttpStatus.CONFLICT);
    const amount = input.amount ?? claim.amount;
    // The gym's own transaction ID (e.g. FT Id) wins over what the member typed.
    const reference = input.reference ?? claim.reference;
    if (input.reference) {
      const [recorded, claimed] = await Promise.all([
        this.prisma.db.payment.findFirst({ where: { method: claim.method, reference: { equals: input.reference, mode: 'insensitive' }, status: 'COMPLETED' } }),
        this.prisma.db.paymentClaim.findFirst({ where: { id: { not: id }, method: claim.method, reference: { equals: input.reference, mode: 'insensitive' }, status: { in: ['PENDING', 'CONFIRMED'] } } }),
      ]);
      if (recorded || claimed) {
        await this.prisma.db.paymentClaim.updateMany({ where: { id, status: 'PENDING' }, data: { decidedById: null, decidedAt: null } });
        const where = recorded ? `on receipt ${recorded.receiptNumber}` : 'on another payment from the member page';
        throw new AppError('DUPLICATE_REFERENCE', `This transaction ID is already ${where}`, HttpStatus.CONFLICT, { fieldErrors: { reference: 'Already recorded' } });
      }
    }
    const from = claim.payerPhone ? ` · from ${formatPhone(claim.payerPhone)}${claim.payerName ? ` (${claim.payerName})` : ''}` : '';
    let subscriptionId: string | null = null;
    const start = input.startDate ?? fromDbDate(claim.startDate);
    try {
      if (claim.kind === 'RENEW') {
        const sale = await this.subscriptions.create(
          claim.memberId,
          createSubscriptionSchema.parse({
            planId: claim.planId ?? undefined,
            priceOptionId: claim.priceOptionId ?? undefined,
            promotionCode: claim.promotionCode ?? undefined,
            // The day the member chose (or staff's change); a clash fails with OVERLAP and the claim stays waiting.
            // None chosen: after their current membership, never on top of one.
            ...(start ? { startMode: 'CUSTOM', startDate: start } : { onOverlap: 'START_AFTER' }),
            // Part paid from credit: applied now (what they already owe first), the payment pays the rest.
            useCredit: claim.creditToUse != null,
          }),
        );
        subscriptionId = sale.id;
      }
      const payment = await this.payments.create(
        createPaymentSchema.parse({
          memberId: claim.memberId,
          amount,
          method: claim.method,
          reference: reference ?? undefined,
          paidAt: claim.paidAt.toISOString(),
          notes: `${CLAIM_PAYMENT_NOTE}${from}${claim.note ? `: ${claim.note}` : ''}`.slice(0, 1000),
          ...(subscriptionId ? { subscriptionId } : {}),
        }),
        `claim:${claim.id}`,
      );
      const done = await this.prisma.db.$transaction(async (tx) => {
        const row = await tx.paymentClaim.update({ where: { id }, data: { status: 'CONFIRMED', amount, subscriptionId, paymentId: payment.id, ...(claim.reference ? {} : { reference }) } });
        await this.audit.log(
          { action: 'payment_claim.confirmed', entityType: 'Member', entityId: claim.memberId, summary: `Confirmed payment ${reference ?? `from ${formatPhone(claim.payerPhone)}`} (${formatMoney(amount, currentTenant().currency)}) sent from the member page` },
          tx,
        );
        return row;
      });
      if (input.notify) await this.notify(done, 'CLAIM_CONFIRMED', { amount: formatMoney(amount, currentTenant().currency) });
      return this.present(done);
    } catch (e) {
      // Undo: give the claim back, and cancel a membership sold without its payment.
      if (subscriptionId) await this.subscriptions.cancel(subscriptionId, 'Payment from the member page could not be recorded').catch(() => undefined);
      await this.prisma.db.paymentClaim.updateMany({ where: { id, status: 'PENDING' }, data: { decidedById: null, decidedAt: null } });
      throw e;
    }
  }

  async reject(id: string, input: z.infer<typeof rejectClaimSchema>) {
    const claim = await this.prisma.db.paymentClaim.findUnique({ where: { id } });
    if (!claim) throw notFound('Payment claim');
    const u = await this.prisma.db.paymentClaim.updateMany({
      where: { id, status: 'PENDING', decidedById: null },
      data: { status: 'REJECTED', rejectReason: input.reason, decidedById: ctx().userId ?? null, decidedAt: new Date() },
    });
    if (!u.count) throw new AppError('CLAIM_DECIDED', 'This payment was already handled', HttpStatus.CONFLICT);
    await this.audit.log({ action: 'payment_claim.rejected', entityType: 'Member', entityId: claim.memberId, summary: `Did not confirm payment ${claim.reference ?? `from ${formatPhone(claim.payerPhone)}`}`, reason: input.reason });
    const done = await this.prisma.db.paymentClaim.findUniqueOrThrow({ where: { id } });
    if (input.notify) await this.notify(done, 'CLAIM_REJECTED', { reason: input.reason });
    return this.present(done);
  }
}
