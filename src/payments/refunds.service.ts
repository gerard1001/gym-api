import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type PaymentRefund } from '@prisma/client';
import type { z } from 'zod';
import { addDays, formatMoney, type approveRefundSchema, type refundListQuerySchema, type refundPaymentSchema } from '../shared';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, hasPermission } from '../common/request-context';
import { fromDbDate } from '../common/db-dates';
import { zonedDayStart } from '../common/tz';
import { LedgerService, paymentMoney, type PaymentWithMoney } from './ledger.service';

type RefundInput = z.infer<typeof refundPaymentSchema>;

const WITH_PAYMENT = {
  payment: {
    select: {
      id: true,
      receiptNumber: true,
      amount: true,
      paidAt: true,
      status: true,
      member: { select: { id: true, memberNumber: true, fullName: true } },
      billingAccount: { select: { id: true, name: true } },
    },
  },
  allocations: { include: { allocation: { select: { subscriptionId: true, subscription: { select: { planName: true, startDate: true, endDate: true } } } } } },
} satisfies Prisma.PaymentRefundInclude;
type FullRefund = Prisma.PaymentRefundGetPayload<{ include: typeof WITH_PAYMENT }>;

/**
 * Refunds give money back from a payment. Staff who can approve refunds (payments.reverse) record
 * them as done straight away; others (payments.record) create a request that an owner/admin
 * approves — the moment the money is handed back — or rejects. Requests reserve their amount so a
 * payment can never be refunded twice.
 */
@Injectable()
export class RefundsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
  ) {}

  private async names(ids: (string | null)[]) {
    const wanted = [...new Set(ids.filter((x): x is string => !!x))];
    const rows = wanted.length ? await this.prisma.system.user.findMany({ where: { id: { in: wanted } }, select: { id: true, fullName: true } }) : [];
    return new Map(rows.map((u) => [u.id, u.fullName]));
  }

  private present(r: FullRefund, names: Map<string, string>) {
    const { payment } = r;
    return {
      id: r.id,
      refundNumber: r.refundNumber,
      amount: r.amount,
      currency: currentTenant().currency,
      status: r.status,
      method: r.method,
      reference: r.reference,
      reason: r.reason,
      requestedBy: names.get(r.requestedById) ?? null,
      decidedBy: r.decidedById ? (names.get(r.decidedById) ?? null) : null,
      decidedAt: r.decidedAt,
      decisionNote: r.decisionNote,
      refundedAt: r.refundedAt,
      createdAt: r.createdAt,
      payment: { id: payment.id, receiptNumber: payment.receiptNumber, amount: payment.amount, paidAt: payment.paidAt, status: payment.status },
      payer: payment.billingAccount
        ? { type: 'ACCOUNT' as const, id: payment.billingAccount.id, name: payment.billingAccount.name }
        : { type: 'MEMBER' as const, id: payment.member!.id, name: payment.member!.fullName, memberNumber: payment.member!.memberNumber },
      /** Memberships the refund came out of (they owe that amount again). Empty = it came from credit. */
      takenFrom: r.allocations.map((a) => ({
        subscriptionId: a.allocation.subscriptionId,
        planName: a.allocation.subscription.planName,
        startDate: fromDbDate(a.allocation.subscription.startDate),
        endDate: fromDbDate(a.allocation.subscription.endDate),
        amount: a.amount,
      })),
    };
  }

  async get(id: string) {
    const r = await this.prisma.db.paymentRefund.findUnique({ where: { id }, include: WITH_PAYMENT });
    if (!r) throw notFound('Refund');
    return this.present(r, await this.names([r.requestedById, r.decidedById]));
  }

  async list(q: z.infer<typeof refundListQuerySchema>) {
    const tz = currentTenant().timezone;
    const range =
      q.from || q.to ? { ...(q.from ? { gte: zonedDayStart(q.from, tz) } : {}), ...(q.to ? { lt: zonedDayStart(addDays(q.to, 1), tz) } : {}) } : undefined;
    const where: Prisma.PaymentRefundWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.paymentId ? { paymentId: q.paymentId } : {}),
      ...(q.memberId ? { payment: { memberId: q.memberId } } : {}),
      ...(range ? { createdAt: range } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.db.paymentRefund.findMany({ where, include: WITH_PAYMENT, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.db.paymentRefund.count({ where }),
    ]);
    const names = await this.names(rows.flatMap((r) => [r.requestedById, r.decidedById]));
    return { items: rows.map((r) => this.present(r, names)), total, page: q.page, pageSize: q.pageSize };
  }

  private async nextNumber(tx: ScopedTx) {
    const { refundSeq } = await tx.tenant.update({ where: { id: currentTenant().id }, data: { refundSeq: { increment: 1 } }, select: { refundSeq: true } });
    return `RF${String(refundSeq).padStart(6, '0')}`;
  }

  private async lockPayment(tx: ScopedTx, paymentId: string): Promise<PaymentWithMoney> {
    await this.ledger.lockPayments(tx, [paymentId]);
    const p = await this.ledger.loadPayment(tx, paymentId);
    if (!p) throw notFound('Payment');
    return p;
  }

  private payerName(p: { memberId: string | null; billingAccountId: string | null }, tx: ScopedTx) {
    return p.billingAccountId
      ? tx.billingAccount.findUniqueOrThrow({ where: { id: p.billingAccountId } }).then((a) => a.name)
      : tx.member.findUniqueOrThrow({ where: { id: p.memberId! } }).then((m) => m.fullName);
  }

  private auditTarget(p: { memberId: string | null; billingAccountId: string | null }) {
    return p.billingAccountId ? { entityType: 'BillingAccount', entityId: p.billingAccountId } : { entityType: 'Member', entityId: p.memberId };
  }

  /** Mark a (locked) REQUESTED refund as handed back: take it out of the payment and its memberships. */
  private async complete(tx: ScopedTx, payment: PaymentWithMoney, refund: PaymentRefund, data: Prisma.PaymentRefundUncheckedUpdateInput) {
    const now = new Date();
    const done = await tx.paymentRefund.update({ where: { id: refund.id }, data: { ...data, status: 'COMPLETED', refundedAt: now, decidedAt: now, decidedById: ctx().userId } });
    const touched = await this.ledger.takeRefund(tx, payment, done);
    return { done, touched };
  }

  /** Refund (or request a refund of) part or all of a payment. */
  async create(paymentId: string, input: RefundInput, idempotencyKey?: string) {
    const key = idempotencyKey?.trim().slice(0, 100) || null;
    if (key) {
      const existing = await this.prisma.db.paymentRefund.findFirst({ where: { idempotencyKey: key } });
      if (existing) {
        if (existing.paymentId !== paymentId || existing.amount !== input.amount) {
          throw new AppError('IDEMPOTENCY_CONFLICT', 'This request key was already used for a different refund', HttpStatus.CONFLICT);
        }
        return { ...(await this.get(existing.id)), replayed: true };
      }
    }
    const direct = hasPermission('payments.reverse');
    try {
      const id = await this.prisma.db.$transaction(async (tx) => {
        const p = await this.lockPayment(tx, paymentId);
        if (p.status !== 'COMPLETED') throw new AppError('NOT_REFUNDABLE', 'Only a completed payment can be refunded');
        const money = paymentMoney(p);
        if (input.amount > money.refundable) {
          throw new AppError(
            'REFUND_TOO_LARGE',
            `At most ${formatMoney(money.refundable, p.currency)} can still be refunded` + (money.pendingRefunds ? ` (${formatMoney(money.pendingRefunds, p.currency)} is already requested)` : ''),
            400,
            { fieldErrors: { amount: 'More than what remains of the payment' }, refundable: money.refundable },
          );
        }
        const refund = await tx.paymentRefund.create({
          data: {
            tenantId: currentTenant().id,
            paymentId: p.id,
            refundNumber: await this.nextNumber(tx),
            amount: input.amount,
            method: input.method,
            reference: input.reference ?? null,
            reason: input.reason,
            requestedById: ctx().userId!,
            idempotencyKey: key,
          },
        });
        const name = await this.payerName(p, tx);
        const what = `${formatMoney(input.amount, p.currency)} of ${p.receiptNumber} to ${name} (${refund.refundNumber})`;
        if (direct) {
          const withRequest = { ...p, refunds: [...p.refunds, refund] };
          const { touched } = await this.complete(tx, withRequest, refund, {});
          await this.audit.log(
            {
              action: 'payment.refunded',
              ...this.auditTarget(p),
              summary: `Refunded ${what}` + (touched.length ? ` — taken off ${touched.length} membership(s)` : ' — from credit'),
              after: { refundId: refund.id, amount: input.amount, takenFrom: touched },
              reason: input.reason,
            },
            tx,
          );
        } else {
          await this.audit.log(
            { action: 'payment.refund_requested', ...this.auditTarget(p), summary: `Requested a refund of ${what}`, after: { refundId: refund.id, amount: input.amount }, reason: input.reason },
            tx,
          );
        }
        return refund.id;
      });
      return { ...(await this.get(id)), replayed: false };
    } catch (e) {
      if (key && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const existing = await this.prisma.db.paymentRefund.findFirst({ where: { idempotencyKey: key } });
        if (existing) return { ...(await this.get(existing.id)), replayed: true };
      }
      throw e;
    }
  }

  private async lockRequest(tx: ScopedTx, id: string) {
    const r = await this.prisma.db.paymentRefund.findUnique({ where: { id } });
    if (!r) throw notFound('Refund');
    const payment = await this.lockPayment(tx, r.paymentId);
    const fresh = payment.refunds.find((x) => x.id === id)!;
    if (fresh.status !== 'REQUESTED') throw new AppError('REFUND_DECIDED', `This refund was already ${fresh.status.toLowerCase()}`, HttpStatus.CONFLICT);
    return { payment, refund: fresh };
  }

  /** The money was handed back. */
  async approve(id: string, input: z.infer<typeof approveRefundSchema>) {
    await this.prisma.db.$transaction(async (tx) => {
      const { payment, refund } = await this.lockRequest(tx, id);
      if (payment.status !== 'COMPLETED') throw new AppError('PAYMENT_REVERSED', 'The payment was reversed — reject this request');
      const { touched } = await this.complete(tx, payment, refund, {
        ...(input.method ? { method: input.method } : {}),
        ...(input.reference !== undefined ? { reference: input.reference } : {}),
        decisionNote: input.note ?? null,
      });
      const name = await this.payerName(payment, tx);
      await this.audit.log(
        {
          action: 'payment.refunded',
          ...this.auditTarget(payment),
          summary: `Approved refund ${refund.refundNumber}: ${formatMoney(refund.amount, payment.currency)} of ${payment.receiptNumber} to ${name}`,
          before: { status: 'REQUESTED' },
          after: { status: 'COMPLETED', refundId: refund.id, takenFrom: touched },
          reason: input.note ?? refund.reason,
        },
        tx,
      );
    });
    return this.get(id);
  }

  async reject(id: string, reason: string) {
    await this.prisma.db.$transaction(async (tx) => {
      const { payment, refund } = await this.lockRequest(tx, id);
      await tx.paymentRefund.update({ where: { id }, data: { status: 'REJECTED', decidedById: ctx().userId, decidedAt: new Date(), decisionNote: reason } });
      await this.audit.log(
        {
          action: 'payment.refund_rejected',
          ...this.auditTarget(payment),
          summary: `Rejected refund request ${refund.refundNumber} (${formatMoney(refund.amount, payment.currency)} of ${payment.receiptNumber})`,
          before: { status: 'REQUESTED' },
          after: { status: 'REJECTED', refundId: refund.id },
          reason,
        },
        tx,
      );
    });
    return this.get(id);
  }
}
