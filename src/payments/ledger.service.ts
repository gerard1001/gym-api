import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type Payment, type PaymentAllocation, type PaymentRefund, type PaymentRefundAllocation, type Subscription } from '@prisma/client';
import { formatMoney } from '../shared';
import type { ScopedTx } from '../prisma/prisma.service';
import { AppError } from '../common/errors';
import { ctx, currentTenant } from '../common/request-context';

/** Who paid: a member, or a billing account (company / group organiser). */
export type Payer = { memberId: string; billingAccountId?: null } | { memberId?: null; billingAccountId: string };

export type PaymentWithMoney = Payment & {
  allocations: (PaymentAllocation & { refundAllocations: PaymentRefundAllocation[] })[];
  refunds: PaymentRefund[];
};

export const WITH_MONEY = {
  allocations: { include: { refundAllocations: true }, orderBy: { createdAt: 'asc' as const } },
  refunds: { orderBy: { createdAt: 'asc' as const } },
} satisfies Prisma.PaymentInclude;

/**
 * The money figures of one payment.
 *  - allocated: what is currently paying for memberships (net of refunds taken from them)
 *  - refunded:  completed refunds; pendingRefunds: requested, not decided yet
 *  - unallocated: the payer's credit held in this payment
 *  - allocatable: credit that may be put towards memberships (pending refunds are kept aside)
 *  - refundable: what can still be refunded
 */
export function paymentMoney(p: PaymentWithMoney) {
  const allocNet = (a: PaymentWithMoney['allocations'][number]) => a.amount - a.refundAllocations.reduce((s, x) => s + x.amount, 0);
  const allocated = p.allocations.reduce((s, a) => s + allocNet(a), 0);
  const refunded = p.refunds.filter((r) => r.status === 'COMPLETED').reduce((s, r) => s + r.amount, 0);
  const pendingRefunds = p.refunds.filter((r) => r.status === 'REQUESTED').reduce((s, r) => s + r.amount, 0);
  if (p.status !== 'COMPLETED') {
    return { allocated: 0, refunded, pendingRefunds, unallocated: 0, allocatable: 0, refundable: 0, allocNet };
  }
  const unallocated = p.amount - refunded - allocated;
  return {
    allocated,
    refunded,
    pendingRefunds,
    unallocated,
    allocatable: Math.max(0, unallocated - pendingRefunds),
    refundable: p.amount - refunded - pendingRefunds,
    allocNet,
  };
}

/** What a membership still owes (0 when cancelled). */
export const owedOn = (s: Pick<Subscription, 'status' | 'price' | 'amountPaid'>) => (s.status === 'CANCELLED' ? 0 : Math.max(0, s.price - s.amountPaid));

export const payerOf = (p: Pick<Payment, 'memberId' | 'billingAccountId'>): Payer =>
  p.billingAccountId ? { billingAccountId: p.billingAccountId } : { memberId: p.memberId! };

/** Memberships a payer is responsible for: a member's own (not billed to an account), or an account's. */
export function payerSubscriptions(payer: Payer): Prisma.SubscriptionWhereInput {
  return payer.billingAccountId ? { billingAccountId: payer.billingAccountId } : { memberId: payer.memberId!, billingAccountId: null };
}

/**
 * Allocation bookkeeping shared by payments, refunds and subscriptions. Every method runs inside
 * the caller's transaction and keeps `subscriptions.amountPaid` in step. Locks: payments first,
 * then subscriptions, each in id order, so concurrent desks never deadlock or double-spend.
 */
@Injectable()
export class LedgerService {
  async lockPayments(tx: ScopedTx, ids: string[]) {
    if (!ids.length) return;
    const list = Prisma.join([...new Set(ids)].sort().map((id) => Prisma.sql`${id}::uuid`));
    await tx.$queryRaw`SELECT id FROM payments WHERE "tenantId" = ${currentTenant().id}::uuid AND id IN (${list}) ORDER BY id FOR UPDATE`;
  }

  async lockSubscriptions(tx: ScopedTx, ids: string[]) {
    if (!ids.length) return;
    const list = Prisma.join([...new Set(ids)].sort().map((id) => Prisma.sql`${id}::uuid`));
    await tx.$queryRaw`SELECT id FROM subscriptions WHERE "tenantId" = ${currentTenant().id}::uuid AND id IN (${list}) ORDER BY id FOR UPDATE`;
  }

  /** Recalculate the amountPaid cache from allocations of completed payments, net of refunds. */
  async recompute(tx: ScopedTx, subscriptionIds: string[]) {
    const ids = [...new Set(subscriptionIds)];
    if (!ids.length) return;
    const list = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
    await tx.$executeRaw`
      UPDATE subscriptions s SET "amountPaid" = COALESCE((
        SELECT SUM(a.amount - COALESCE((SELECT SUM(x.amount) FROM payment_refund_allocations x WHERE x."paymentAllocationId" = a.id), 0))
        FROM payment_allocations a JOIN payments p ON p.id = a."paymentId" AND p.status = 'COMPLETED'
        WHERE a."subscriptionId" = s.id
      ), 0), "updatedAt" = now()
      WHERE s."tenantId" = ${currentTenant().id}::uuid AND s.id IN (${list})`;
    await this.recomputeInvoices(tx, { subscriptionIds: ids });
  }

  /**
   * Invoice cache: amountPaid = what its memberships have been paid (each capped at its line),
   * and the status that follows from it. Drafts keep DRAFT; voided invoices are left alone.
   */
  async recomputeInvoices(tx: ScopedTx, by: { subscriptionIds?: string[]; invoiceIds?: string[] }) {
    let ids = by.invoiceIds ?? [];
    if (!ids.length && by.subscriptionIds?.length) {
      const lines = await tx.invoiceLine.findMany({ where: { active: true, subscriptionId: { in: by.subscriptionIds } }, select: { invoiceId: true } });
      ids = lines.map((l) => l.invoiceId);
    }
    ids = [...new Set(ids)];
    if (!ids.length) return;
    const t = currentTenant().id;
    const list = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
    await tx.$executeRaw`
      UPDATE invoices i SET "amountPaid" = x.paid, "updatedAt" = now(),
        status = CASE
          WHEN i.status = 'DRAFT' THEN i.status
          WHEN x.paid >= i.total THEN 'PAID'::"InvoiceStatus"
          WHEN x.paid > 0 THEN 'PARTIALLY_PAID'::"InvoiceStatus"
          ELSE 'ISSUED'::"InvoiceStatus" END
      FROM (
        SELECT l."invoiceId" AS id, COALESCE(SUM(LEAST(s."amountPaid", l."lineTotal")), 0)::int AS paid
        FROM invoice_lines l JOIN subscriptions s ON s.id = l."subscriptionId"
        WHERE l."tenantId" = ${t}::uuid AND l.active AND l."invoiceId" IN (${list})
        GROUP BY l."invoiceId"
      ) x
      WHERE x.id = i.id AND i."tenantId" = ${t}::uuid AND i.status <> 'VOID'`;
  }

  async loadPayment(tx: ScopedTx, id: string): Promise<PaymentWithMoney | null> {
    return tx.payment.findUnique({ where: { id }, include: WITH_MONEY });
  }

  /** A payer may only pay for memberships they are responsible for, that are not cancelled. */
  assertTarget(payer: Payer, s: Subscription | null | undefined, currency: string, field: string, subscriptionId: string): asserts s is Subscription {
    const fail = (code: string, message: string, status = HttpStatus.BAD_REQUEST) =>
      new AppError(code, message, status, { fieldErrors: { [field]: message }, subscriptionId });
    if (!s) throw fail('SUBSCRIPTION_NOT_FOUND', 'Membership not found', HttpStatus.NOT_FOUND);
    if (payer.billingAccountId ? s.billingAccountId !== payer.billingAccountId : s.memberId !== payer.memberId || s.billingAccountId) {
      throw fail(
        'NOT_PAYERS_MEMBERSHIP',
        s.billingAccountId && !payer.billingAccountId
          ? `${s.planName} is paid by a billing account — record the payment on the account`
          : `${s.planName} is not paid by this payer`,
      );
    }
    if (s.status === 'CANCELLED') throw fail('CANCELLED', `${s.planName} is cancelled`);
    if (s.currency !== currency) throw fail('CURRENCY_MISMATCH', `${s.planName} is priced in ${s.currency}`);
  }

  /**
   * Put part of a (locked, completed) payment towards memberships of its payer.
   * Each amount must fit what the membership still owes and what the payment has left.
   */
  async allocate(tx: ScopedTx, payment: PaymentWithMoney, list: { subscriptionId: string; amount: number }[], invoiceId: string | null = null) {
    if (!list.length) return [];
    if (payment.status !== 'COMPLETED') throw new AppError('PAYMENT_REVERSED', 'This payment was reversed');
    const money = paymentMoney(payment);
    const total = list.reduce((s, a) => s + a.amount, 0);
    if (total > money.allocatable) {
      throw new AppError(
        'NOT_ENOUGH_CREDIT',
        `Only ${formatMoney(money.allocatable, payment.currency)} of ${payment.receiptNumber} is free to allocate`,
        HttpStatus.BAD_REQUEST,
        { available: money.allocatable, ...(money.pendingRefunds ? { pendingRefunds: money.pendingRefunds } : {}) },
      );
    }
    await this.lockSubscriptions(tx, list.map((a) => a.subscriptionId));
    const subs = await tx.subscription.findMany({ where: { id: { in: list.map((a) => a.subscriptionId) } } });
    const payer = payerOf(payment);
    for (const [i, a] of list.entries()) {
      const s = subs.find((x) => x.id === a.subscriptionId);
      this.assertTarget(payer, s, payment.currency, `allocations.${i}.subscriptionId`, a.subscriptionId);
      const owed = owedOn(s!);
      if (a.amount > owed) {
        throw new AppError('ALLOCATION_EXCEEDS_BALANCE', `${s!.planName} only owes ${formatMoney(owed, s!.currency)}`, HttpStatus.BAD_REQUEST, {
          fieldErrors: { [`allocations.${i}.amount`]: 'More than the membership owes' },
          subscriptionId: a.subscriptionId,
          owed,
        });
      }
    }
    const rows = [];
    for (const a of list) {
      rows.push(
        await tx.paymentAllocation.upsert({
          where: { paymentId_subscriptionId: { paymentId: payment.id, subscriptionId: a.subscriptionId } },
          create: { tenantId: currentTenant().id, paymentId: payment.id, subscriptionId: a.subscriptionId, invoiceId, amount: a.amount, createdById: ctx().userId ?? null },
          update: { amount: { increment: a.amount }, ...(invoiceId ? { invoiceId } : {}) },
        }),
      );
    }
    await this.recompute(tx, list.map((a) => a.subscriptionId));
    return rows;
  }

  /**
   * Settle a payer's unpaid memberships (oldest first) from their credit (oldest payment first).
   * Pass `paymentIds` to only spend those payments, and `last` to settle that membership after
   * every other one (a new sale paid from credit: what was already owed comes first).
   * Returns what was allocated.
   */
  async autoAllocate(tx: ScopedTx, payer: Payer, paymentIds?: string[], last?: string) {
    const candidates = await tx.payment.findMany({
      where: { ...(payer.billingAccountId ? { billingAccountId: payer.billingAccountId } : { memberId: payer.memberId }), status: 'COMPLETED', ...(paymentIds ? { id: { in: paymentIds } } : {}) },
      select: { id: true },
    });
    await this.lockPayments(tx, candidates.map((p) => p.id));
    const payments = (
      await tx.payment.findMany({ where: { id: { in: candidates.map((p) => p.id) } }, include: WITH_MONEY, orderBy: [{ paidAt: 'asc' }, { createdAt: 'asc' }] })
    ).filter((p) => paymentMoney(p).allocatable > 0);
    if (!payments.length) return [];
    const open = (
      await tx.subscription.findMany({
        where: { ...payerSubscriptions(payer), status: { not: 'CANCELLED' } },
        orderBy: [{ startDate: 'asc' }, { createdAt: 'asc' }],
      })
    ).sort((a, b) => Number(a.id === last) - Number(b.id === last));
    await this.lockSubscriptions(tx, open.filter((s) => owedOn(s) > 0).map((s) => s.id));
    const fresh = await tx.subscription.findMany({ where: { id: { in: open.map((s) => s.id) } } });
    const owed = new Map(fresh.map((s) => [s.id, owedOn(s)]));
    const done: { paymentId: string; receiptNumber: string; subscriptionId: string; planName: string; amount: number }[] = [];
    for (const p of payments) {
      let left = paymentMoney(p).allocatable;
      const plan: { subscriptionId: string; amount: number }[] = [];
      for (const s of open) {
        if (left <= 0) break;
        const o = owed.get(s.id) ?? 0;
        if (o <= 0 || s.currency !== p.currency) continue;
        const amount = Math.min(o, left);
        plan.push({ subscriptionId: s.id, amount });
        owed.set(s.id, o - amount);
        left -= amount;
        done.push({ paymentId: p.id, receiptNumber: p.receiptNumber, subscriptionId: s.id, planName: s.planName, amount });
      }
      await this.allocate(tx, p, plan);
    }
    return done;
  }

  /**
   * A membership was cancelled: what was paid towards it goes back to the payer's credit.
   * Allocations already refunded keep the refunded part (the refund history stays intact).
   */
  async release(tx: ScopedTx, subscriptionId: string) {
    const where = { subscriptionId, payment: { status: 'COMPLETED' as const } };
    const before = await tx.paymentAllocation.findMany({ where, select: { paymentId: true } });
    // Same lock order as allocate(): payments, then the subscription. Re-read once locked.
    await this.lockPayments(tx, before.map((a) => a.paymentId));
    await this.lockSubscriptions(tx, [subscriptionId]);
    const allocs = await tx.paymentAllocation.findMany({ where, include: { refundAllocations: true } });
    let released = 0;
    for (const a of allocs) {
      const taken = a.refundAllocations.reduce((s, x) => s + x.amount, 0);
      const net = a.amount - taken;
      if (net <= 0) continue;
      released += net;
      if (taken === 0) await tx.paymentAllocation.delete({ where: { id: a.id } });
      else await tx.paymentAllocation.update({ where: { id: a.id }, data: { amount: taken } });
    }
    await this.recompute(tx, [subscriptionId]);
    return released;
  }

  /** Take money off one membership (keeps it as credit). `amount` defaults to all of it. */
  async unallocate(tx: ScopedTx, payment: PaymentWithMoney, subscriptionId: string, amount?: number) {
    const a = payment.allocations.find((x) => x.subscriptionId === subscriptionId);
    const net = a ? paymentMoney(payment).allocNet(a) : 0;
    if (!a || net <= 0) throw new AppError('NOT_ALLOCATED', `${payment.receiptNumber} is not paying for that membership`, HttpStatus.BAD_REQUEST);
    const take = amount ?? net;
    if (take > net) throw new AppError('UNALLOCATE_TOO_LARGE', `Only ${formatMoney(net, payment.currency)} of ${payment.receiptNumber} is on that membership`);
    await this.lockSubscriptions(tx, [subscriptionId]);
    if (take === a.amount) await tx.paymentAllocation.delete({ where: { id: a.id } });
    else await tx.paymentAllocation.update({ where: { id: a.id }, data: { amount: a.amount - take } });
    await this.recompute(tx, [subscriptionId]);
    return take;
  }

  /**
   * A refund completed: take it from the payment's unallocated money first, then from its
   * allocations, newest first. The memberships it comes out of owe that amount again.
   */
  async takeRefund(tx: ScopedTx, payment: PaymentWithMoney, refund: PaymentRefund) {
    const money = paymentMoney(payment);
    // The refund being completed is still REQUESTED in `payment`, so it is part of pendingRefunds:
    // the free credit it may use is all of the unallocated money.
    let rest = refund.amount - Math.min(refund.amount, Math.max(0, money.unallocated));
    const touched: { subscriptionId: string; amount: number }[] = [];
    for (const a of [...payment.allocations].reverse()) {
      if (rest <= 0) break;
      const net = money.allocNet(a);
      if (net <= 0) continue;
      const amount = Math.min(net, rest);
      await tx.paymentRefundAllocation.create({ data: { tenantId: currentTenant().id, refundId: refund.id, paymentAllocationId: a.id, amount } });
      touched.push({ subscriptionId: a.subscriptionId, amount });
      rest -= amount;
    }
    if (rest > 0) throw new AppError('REFUND_TOO_LARGE', 'This refund is more than what is left of the payment');
    await this.recompute(tx, touched.map((t) => t.subscriptionId));
    return touched;
  }
}
