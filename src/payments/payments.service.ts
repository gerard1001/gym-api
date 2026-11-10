import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type Payment } from '@prisma/client';
import type { z } from 'zod';
import { addDays, formatMoney, PAYMENT_METHOD_LABELS, type createPaymentSchema, type paymentListQuerySchema, type refundPaymentSchema } from '../shared';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant } from '../common/request-context';
import { zonedDayStart } from '../common/tz';

type CreateInput = z.infer<typeof createPaymentSchema>;

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Recalculate what has been paid towards a subscription from its completed payments.
   * Always called inside the same transaction as the payment change.
   * (Payment status and membership status are independent — paying never activates
   * a membership, and an unpaid membership stays active.)
   */
  private async recomputeSubscription(tx: ScopedTx, subscriptionId: string | null) {
    if (!subscriptionId) return;
    const sums = await tx.payment.groupBy({
      by: ['type'],
      where: { subscriptionId, status: 'COMPLETED' },
      _sum: { amount: true },
    });
    const paid = sums.find((s) => s.type === 'PAYMENT')?._sum.amount ?? 0;
    const refunded = sums.find((s) => s.type === 'REFUND')?._sum.amount ?? 0;
    await tx.subscription.update({ where: { id: subscriptionId }, data: { amountPaid: paid - refunded } });
  }

  private async nextReceipt(tx: ScopedTx) {
    const { receiptSeq } = await tx.tenant.update({
      where: { id: currentTenant().id },
      data: { receiptSeq: { increment: 1 } },
      select: { receiptSeq: true },
    });
    return `R${String(receiptSeq).padStart(6, '0')}`;
  }

  async create(input: CreateInput, idempotencyKey?: string) {
    const tenant = currentTenant();
    const key = idempotencyKey?.trim().slice(0, 100) || null;

    if (key) {
      const existing = await this.prisma.db.payment.findFirst({ where: { idempotencyKey: key } });
      if (existing) return this.replay(existing, input);
    }

    const member = await this.prisma.db.member.findUnique({ where: { id: input.memberId } });
    if (!member) throw notFound('Member');
    if (input.subscriptionId) {
      const sub = await this.prisma.db.subscription.findUnique({ where: { id: input.subscriptionId } });
      if (!sub || sub.memberId !== member.id) throw new AppError('BAD_SUBSCRIPTION', 'That membership does not belong to this member');
      if (sub.status === 'CANCELLED') throw new AppError('CANCELLED', 'Payments cannot be added to a cancelled membership');
    }
    const paidAt = input.paidAt ? new Date(input.paidAt) : new Date();
    if (paidAt.getTime() > Date.now() + 5 * 60_000) {
      throw new AppError('VALIDATION_FAILED', 'Payment date cannot be in the future', 400, { fieldErrors: { paidAt: 'In the future' } });
    }

    try {
      return await this.prisma.db.$transaction(async (tx) => {
        const payment = await tx.payment.create({
          data: {
            tenantId: tenant.id,
            memberId: member.id,
            subscriptionId: input.subscriptionId ?? null,
            receiptNumber: await this.nextReceipt(tx),
            type: 'PAYMENT',
            amount: input.amount,
            currency: tenant.currency,
            method: input.method,
            methodOther: input.method === 'OTHER' ? input.methodOther : null,
            reference: input.reference,
            paidAt,
            notes: input.notes,
            idempotencyKey: key,
            recordedById: ctx().userId!,
          },
        });
        await this.recomputeSubscription(tx, payment.subscriptionId);
        await this.audit.log(
          {
            action: 'payment.recorded',
            entityType: 'Member',
            entityId: member.id,
            summary: `Recorded ${formatMoney(payment.amount, payment.currency)} ${PAYMENT_METHOD_LABELS[payment.method]} payment from ${member.fullName} (${payment.receiptNumber})`,
            after: { paymentId: payment.id, amount: payment.amount, method: payment.method, subscriptionId: payment.subscriptionId },
          },
          tx,
        );
        return { ...payment, replayed: false };
      });
    } catch (e) {
      // Two identical requests raced: the other one won, return it.
      if (key && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const existing = await this.prisma.db.payment.findFirst({ where: { idempotencyKey: key } });
        if (existing) return this.replay(existing, input);
      }
      throw e;
    }
  }

  private replay(existing: Payment, input: CreateInput) {
    const same =
      existing.memberId === input.memberId &&
      existing.amount === input.amount &&
      (existing.subscriptionId ?? null) === (input.subscriptionId ?? null);
    if (!same) {
      throw new AppError('IDEMPOTENCY_CONFLICT', 'This request key was already used for a different payment', HttpStatus.CONFLICT);
    }
    return { ...existing, replayed: true };
  }

  private async lockPayment(tx: ScopedTx, id: string) {
    // Row lock so concurrent refunds/reversals of the same payment are serialized.
    await tx.$queryRaw`SELECT id FROM payments WHERE id = ${id}::uuid AND "tenantId" = ${currentTenant().id}::uuid FOR UPDATE`;
    const p = await tx.payment.findUnique({ where: { id }, include: { member: { select: { fullName: true } } } });
    if (!p) throw notFound('Payment');
    return p;
  }

  async reverse(id: string, reason: string) {
    return this.prisma.db.$transaction(async (tx) => {
      const p = await this.lockPayment(tx, id);
      if (p.status === 'REVERSED') throw new AppError('ALREADY_REVERSED', 'This payment was already reversed');
      if (p.type === 'PAYMENT') {
        const refunds = await tx.payment.count({ where: { refundOfId: p.id, status: 'COMPLETED' } });
        if (refunds) throw new AppError('HAS_REFUNDS', 'Reverse the refunds of this payment first');
      }
      const updated = await tx.payment.update({
        where: { id },
        data: { status: 'REVERSED', reversedAt: new Date(), reversedById: ctx().userId, reversalReason: reason },
      });
      await this.recomputeSubscription(tx, p.subscriptionId);
      await this.audit.log(
        {
          action: 'payment.reversed',
          entityType: 'Member',
          entityId: p.memberId,
          summary: `Reversed ${p.type === 'REFUND' ? 'refund' : 'payment'} ${p.receiptNumber} of ${formatMoney(p.amount, p.currency)} (${p.member.fullName})`,
          before: { status: 'COMPLETED' },
          after: { status: 'REVERSED', paymentId: p.id },
          reason,
        },
        tx,
      );
      return updated;
    });
  }

  async refund(id: string, input: z.infer<typeof refundPaymentSchema>) {
    return this.prisma.db.$transaction(async (tx) => {
      const p = await this.lockPayment(tx, id);
      if (p.type !== 'PAYMENT' || p.status !== 'COMPLETED') throw new AppError('NOT_REFUNDABLE', 'Only a completed payment can be refunded');
      const agg = await tx.payment.aggregate({ where: { refundOfId: p.id, status: 'COMPLETED' }, _sum: { amount: true } });
      const alreadyRefunded = agg._sum.amount ?? 0;
      const remaining = p.amount - alreadyRefunded;
      if (input.amount > remaining) {
        throw new AppError('REFUND_TOO_LARGE', `At most ${formatMoney(remaining, p.currency)} can still be refunded`, 400, {
          fieldErrors: { amount: 'More than what remains of the payment' },
        });
      }
      const refund = await tx.payment.create({
        data: {
          tenantId: currentTenant().id,
          memberId: p.memberId,
          subscriptionId: p.subscriptionId,
          receiptNumber: await this.nextReceipt(tx),
          type: 'REFUND',
          amount: input.amount,
          currency: p.currency,
          method: input.method,
          paidAt: new Date(),
          notes: input.reason,
          refundOfId: p.id,
          recordedById: ctx().userId!,
        },
      });
      await this.recomputeSubscription(tx, p.subscriptionId);
      await this.audit.log(
        {
          action: 'payment.refunded',
          entityType: 'Member',
          entityId: p.memberId,
          summary: `Refunded ${formatMoney(input.amount, p.currency)} of ${p.receiptNumber} to ${p.member.fullName}`,
          after: { refundId: refund.id, amount: input.amount },
          reason: input.reason,
        },
        tx,
      );
      return refund;
    });
  }

  async list(q: z.infer<typeof paymentListQuerySchema>) {
    const tz = currentTenant().timezone;
    const where: Prisma.PaymentWhereInput = {
      ...(q.memberId ? { memberId: q.memberId } : {}),
      ...(q.method ? { method: q.method } : {}),
      ...(q.includeReversed ? {} : { status: 'COMPLETED' }),
      ...(q.from || q.to
        ? {
            paidAt: {
              ...(q.from ? { gte: zonedDayStart(q.from, tz) } : {}),
              ...(q.to ? { lt: zonedDayStart(addDays(q.to, 1), tz) } : {}),
            },
          }
        : {}),
    };
    const [rows, total, sums] = await Promise.all([
      this.prisma.db.payment.findMany({
        where,
        include: { member: { select: { id: true, fullName: true, memberNumber: true } }, subscription: { select: { planName: true } } },
        orderBy: { paidAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.db.payment.count({ where }),
      this.prisma.db.payment.groupBy({ by: ['type'], where: { ...where, status: 'COMPLETED' }, _sum: { amount: true } }),
    ]);
    const staff = await this.prisma.system.user.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.recordedById))] } },
      select: { id: true, fullName: true },
    });
    const names = new Map(staff.map((s) => [s.id, s.fullName]));
    const received = sums.find((s) => s.type === 'PAYMENT')?._sum.amount ?? 0;
    const refunded = sums.find((s) => s.type === 'REFUND')?._sum.amount ?? 0;
    return {
      items: rows.map((r) => ({ ...r, planName: r.subscription?.planName ?? null, subscription: undefined, recordedBy: names.get(r.recordedById) ?? null })),
      total,
      page: q.page,
      pageSize: q.pageSize,
      totals: { received, refunded, net: received - refunded },
    };
  }
}
