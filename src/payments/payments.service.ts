import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type PaymentMethod } from '@prisma/client';
import type { z } from 'zod';
import {
  addDays,
  dateInTimezone,
  formatMoney,
  fromMinorUnits,
  PAYMENT_METHOD_LABELS,
  type allocatePaymentSchema,
  type createPaymentSchema,
  type paymentListQuerySchema,
  type unallocatePaymentSchema,
  type updatePaymentSchema,
} from '../shared';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday, hasPermission } from '../common/request-context';
import { fromDbDate } from '../common/db-dates';
import { toZonedIso, zonedDayStart } from '../common/tz';
import { toCsv } from '../common/csv';
import { BranchesService } from '../branches/branches.service';
import { LedgerService, owedOn, paymentMoney, payerOf, payerSubscriptions, WITH_MONEY, type Payer, type PaymentWithMoney } from './ledger.service';

type CreateInput = z.infer<typeof createPaymentSchema>;

/** How a new payment is put towards memberships. */
export type AllocationMode =
  | { mode: 'list'; list: { subscriptionId: string; amount: number }[] }
  /** Up to what that membership owes; the rest stays as credit. */
  | { mode: 'subscription'; subscriptionId: string }
  /** Oldest unpaid memberships of the payer first. */
  | { mode: 'auto' }
  /** The invoice's memberships in line order (allocations remember the invoice). */
  | { mode: 'invoice'; invoiceId: string }
  | { mode: 'none' };

export interface RecordInput {
  payer: Payer;
  amount: number;
  method: PaymentMethod;
  methodOther?: string | null;
  reference?: string | null;
  paidAt?: Date;
  notes?: string | null;
  branchId: string | null;
  idempotencyKey?: string | null;
}

const FULL = {
  ...WITH_MONEY,
  allocations: {
    include: {
      refundAllocations: true,
      invoice: { select: { id: true, invoiceNumber: true } },
      subscription: {
        select: {
          id: true,
          planName: true,
          priceOptionName: true,
          startDate: true,
          endDate: true,
          status: true,
          price: true,
          amountPaid: true,
          member: { select: { id: true, memberNumber: true, fullName: true } },
        },
      },
    },
    orderBy: { createdAt: 'asc' as const },
  },
  member: { select: { id: true, memberNumber: true, fullName: true, phone: true } },
  billingAccount: { select: { id: true, name: true, payerType: true, contactName: true, contactPhone: true } },
  branch: { select: { id: true, name: true } },
} satisfies Prisma.PaymentInclude;
type FullPayment = Prisma.PaymentGetPayload<{ include: typeof FULL }>;

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly branches: BranchesService,
  ) {}

  // ---------- Presenting ----------

  private async staffNames(ids: (string | null | undefined)[]) {
    const wanted = [...new Set(ids.filter((x): x is string => !!x))];
    if (!wanted.length) return new Map<string, string>();
    const rows = await this.prisma.system.user.findMany({ where: { id: { in: wanted } }, select: { id: true, fullName: true } });
    return new Map(rows.map((u) => [u.id, u.fullName]));
  }

  present(p: FullPayment, names: Map<string, string>) {
    const money = paymentMoney(p);
    return {
      id: p.id,
      receiptNumber: p.receiptNumber,
      amount: p.amount,
      currency: p.currency,
      method: p.method,
      methodOther: p.methodOther,
      reference: p.reference,
      paidAt: p.paidAt,
      notes: p.notes,
      status: p.status,
      reversedAt: p.reversedAt,
      reversedBy: p.reversedById ? (names.get(p.reversedById) ?? null) : null,
      reversalReason: p.reversalReason,
      payer: p.billingAccount
        ? { type: 'ACCOUNT' as const, id: p.billingAccount.id, name: p.billingAccount.name }
        : { type: 'MEMBER' as const, id: p.member!.id, name: p.member!.fullName, memberNumber: p.member!.memberNumber },
      member: p.member,
      billingAccount: p.billingAccount,
      branch: p.branch,
      /** What the payment pays for, net of refunds taken from each membership. */
      allocations: p.allocations
        .map((a) => ({
          id: a.id,
          subscriptionId: a.subscriptionId,
          planName: a.subscription.planName,
          priceOptionName: a.subscription.priceOptionName,
          startDate: fromDbDate(a.subscription.startDate),
          endDate: fromDbDate(a.subscription.endDate),
          member: a.subscription.member,
          invoice: a.invoice,
          amount: money.allocNet(a),
          refunded: a.amount - money.allocNet(a),
        }))
        .filter((a) => a.amount > 0 || a.refunded > 0),
      allocated: money.allocated,
      /** Kept as the payer's credit (not paying for any membership yet). */
      unallocated: money.unallocated,
      refunded: money.refunded,
      pendingRefunds: money.pendingRefunds,
      refundable: money.refundable,
      refunds: p.refunds.map((r) => ({
        id: r.id,
        refundNumber: r.refundNumber,
        amount: r.amount,
        status: r.status,
        method: r.method,
        reason: r.reason,
        refundedAt: r.refundedAt,
        createdAt: r.createdAt,
      })),
      recordedBy: names.get(p.recordedById) ?? null,
      createdAt: p.createdAt,
    };
  }

  async get(id: string) {
    const p = await this.prisma.db.payment.findUnique({ where: { id }, include: FULL });
    if (!p) throw notFound('Payment');
    return this.present(p, await this.staffNames([p.recordedById, p.reversedById]));
  }

  /** Everything a printed / WhatsApp receipt needs. */
  async receipt(id: string) {
    const p = await this.get(id);
    const tenant = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: currentTenant().id } });
    const fmt = (n: number) => formatMoney(n, p.currency);
    const lines = p.allocations
      .filter((a) => a.amount > 0)
      .map((a) => ({
        description: `${a.planName}${a.priceOptionName && a.priceOptionName !== a.planName ? ` — ${a.priceOptionName}` : ''}`,
        member: p.payer.type === 'ACCOUNT' ? a.member.fullName : null,
        period: a.startDate === a.endDate ? a.startDate : `${a.startDate} → ${a.endDate}`,
        amount: a.amount,
        amountLabel: fmt(a.amount),
      }));
    return {
      gym: {
        name: tenant.name,
        address: tenant.address,
        phone: tenant.phone,
        email: tenant.email,
        logoUrl: tenant.logoPath ? `/api/files/${tenant.logoPath}` : null,
        brandColor: tenant.brandColor,
      },
      receiptNumber: p.receiptNumber,
      status: p.status,
      paidAt: p.paidAt,
      paidOn: dateInTimezone(p.paidAt, tenant.timezone),
      payer: {
        ...p.payer,
        phone: p.member?.phone ?? p.billingAccount?.contactPhone ?? null,
        contactName: p.billingAccount?.contactName ?? null,
      },
      method: p.method === 'OTHER' && p.methodOther ? p.methodOther : PAYMENT_METHOD_LABELS[p.method],
      reference: p.reference,
      lines,
      creditKept: p.unallocated,
      refunded: p.refunded,
      total: p.amount,
      totalLabel: fmt(p.amount),
      currency: p.currency,
      receivedBy: p.recordedBy,
      branch: p.branch?.name ?? null,
      notes: p.notes,
    };
  }

  // ---------- Recording ----------

  private async nextReceipt(tx: ScopedTx) {
    const { receiptSeq } = await tx.tenant.update({
      where: { id: currentTenant().id },
      data: { receiptSeq: { increment: 1 } },
      select: { receiptSeq: true },
    });
    return `R${String(receiptSeq).padStart(6, '0')}`;
  }

  /**
   * Insert a payment and allocate it, inside the caller's transaction (also used by sales).
   * Writes the audit entry. Returns the payment id.
   */
  async recordInTx(tx: ScopedTx, input: RecordInput, allocation: AllocationMode, payerName: string) {
    const tenant = currentTenant();
    const payment = await tx.payment.create({
      data: {
        tenantId: tenant.id,
        memberId: input.payer.memberId ?? null,
        billingAccountId: input.payer.billingAccountId ?? null,
        branchId: input.branchId,
        receiptNumber: await this.nextReceipt(tx),
        amount: input.amount,
        currency: tenant.currency,
        method: input.method,
        methodOther: input.method === 'OTHER' ? (input.methodOther ?? null) : null,
        reference: input.reference ?? null,
        paidAt: input.paidAt ?? new Date(),
        notes: input.notes ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        recordedById: ctx().userId!,
      },
    });
    const loaded = (await this.ledger.loadPayment(tx, payment.id))!;
    let allocated: { subscriptionId: string; amount: number }[] = [];
    if (allocation.mode === 'list') {
      await this.ledger.allocate(tx, loaded, allocation.list);
      allocated = allocation.list;
    } else if (allocation.mode === 'subscription') {
      await this.ledger.lockSubscriptions(tx, [allocation.subscriptionId]);
      const sub = await tx.subscription.findUnique({ where: { id: allocation.subscriptionId } });
      this.ledger.assertTarget(input.payer, sub, payment.currency, 'subscriptionId', allocation.subscriptionId);
      const amount = Math.min(input.amount, owedOn(sub));
      if (amount > 0) {
        allocated = [{ subscriptionId: sub.id, amount }];
        await this.ledger.allocate(tx, loaded, allocated);
      }
    } else if (allocation.mode === 'invoice') {
      const lines = await tx.invoiceLine.findMany({ where: { invoiceId: allocation.invoiceId, active: true, subscriptionId: { not: null } }, orderBy: { sortOrder: 'asc' } });
      const ids = lines.map((l) => l.subscriptionId!);
      await this.ledger.lockSubscriptions(tx, ids);
      const subs = await tx.subscription.findMany({ where: { id: { in: ids } } });
      let left = input.amount;
      for (const id of ids) {
        const owed = owedOn(subs.find((x) => x.id === id)!);
        if (left <= 0) break;
        if (owed <= 0) continue;
        const amount = Math.min(owed, left);
        allocated.push({ subscriptionId: id, amount });
        left -= amount;
      }
      if (allocated.length) await this.ledger.allocate(tx, loaded, allocated, allocation.invoiceId);
    } else if (allocation.mode === 'auto') {
      allocated = await this.ledger.autoAllocate(tx, input.payer, [payment.id]);
    }
    const total = allocated.reduce((s, a) => s + a.amount, 0);
    const credit = input.amount - total;
    await this.audit.log(
      {
        action: 'payment.recorded',
        entityType: input.payer.billingAccountId ? 'BillingAccount' : 'Member',
        entityId: input.payer.billingAccountId ?? input.payer.memberId,
        summary:
          `Recorded ${formatMoney(payment.amount, payment.currency)} ${PAYMENT_METHOD_LABELS[payment.method]} payment from ${payerName} (${payment.receiptNumber})` +
          (credit > 0 ? ` — ${formatMoney(credit, payment.currency)} kept as credit` : ''),
        after: { paymentId: payment.id, amount: payment.amount, method: payment.method, allocations: allocated },
      },
      tx,
    );
    return payment.id;
  }

  private async resolvePayer(input: { memberId?: string | null; billingAccountId?: string | null }) {
    if (input.billingAccountId) {
      const a = await this.prisma.db.billingAccount.findUnique({ where: { id: input.billingAccountId } });
      if (!a) throw new AppError('BILLING_ACCOUNT_NOT_FOUND', 'Billing account not found', HttpStatus.NOT_FOUND, { fieldErrors: { billingAccountId: 'Not found' } });
      return { payer: { billingAccountId: a.id } as Payer, name: a.name, branchId: null as string | null };
    }
    const m = await this.prisma.db.member.findUnique({ where: { id: input.memberId! } });
    if (!m) throw notFound('Member');
    if (m.mergedIntoId) {
      throw new AppError('MEMBER_MERGED', `${m.fullName} was merged into another member — record the payment there`, HttpStatus.BAD_REQUEST, { mergedIntoId: m.mergedIntoId });
    }
    return { payer: { memberId: m.id } as Payer, name: m.fullName, branchId: m.branchId };
  }

  async create(input: CreateInput, idempotencyKey?: string) {
    const key = idempotencyKey?.trim().slice(0, 100) || null;
    if (key) {
      const existing = await this.prisma.db.payment.findFirst({ where: { idempotencyKey: key } });
      if (existing) return this.replay(existing, input);
    }
    const { payer, name, branchId: payerBranch } = await this.resolvePayer(input);
    const branchId = input.branchId ? (await this.branches.assertBranch(input.branchId)).id : payerBranch;
    const paidAt = input.paidAt ? new Date(input.paidAt) : new Date();
    if (paidAt.getTime() > Date.now() + 5 * 60_000) {
      throw new AppError('VALIDATION_FAILED', 'Payment date cannot be in the future', 400, { fieldErrors: { paidAt: 'In the future' } });
    }
    const allocation: AllocationMode = input.allocations
      ? { mode: 'list', list: input.allocations }
      : input.subscriptionId
        ? { mode: 'subscription', subscriptionId: input.subscriptionId }
        : input.autoAllocate
          ? { mode: 'auto' }
          : { mode: 'none' };
    try {
      const id = await this.prisma.db.$transaction((tx) =>
        this.recordInTx(
          tx,
          { payer, amount: input.amount, method: input.method, methodOther: input.methodOther, reference: input.reference, paidAt, notes: input.notes, branchId, idempotencyKey: key },
          allocation,
          name,
        ),
      );
      return { ...(await this.get(id)), replayed: false };
    } catch (e) {
      // Two identical requests raced: the other one won, return it.
      if (key && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const existing = await this.prisma.db.payment.findFirst({ where: { idempotencyKey: key } });
        if (existing) return this.replay(existing, input);
      }
      throw e;
    }
  }

  private async replay(existing: { id: string; memberId: string | null; billingAccountId: string | null; amount: number }, input: CreateInput) {
    const same =
      (existing.memberId ?? null) === (input.memberId ?? null) &&
      (existing.billingAccountId ?? null) === (input.billingAccountId ?? null) &&
      existing.amount === input.amount;
    if (!same) {
      throw new AppError('IDEMPOTENCY_CONFLICT', 'This request key was already used for a different payment', HttpStatus.CONFLICT);
    }
    return { ...(await this.get(existing.id)), replayed: true };
  }

  // ---------- Corrections ----------

  private async lockAndLoad(tx: ScopedTx, id: string): Promise<PaymentWithMoney> {
    await this.ledger.lockPayments(tx, [id]);
    const p = await this.ledger.loadPayment(tx, id);
    if (!p) throw notFound('Payment');
    return p;
  }

  private auditTarget(p: { memberId: string | null; billingAccountId: string | null }) {
    return p.billingAccountId ? { entityType: 'BillingAccount', entityId: p.billingAccountId } : { entityType: 'Member', entityId: p.memberId };
  }

  /** Fix the reference or notes. Amount, payer and method are never edited — reverse and record again. */
  async update(id: string, body: z.infer<typeof updatePaymentSchema>) {
    const input = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) as typeof body;
    const p = await this.prisma.db.payment.findUnique({ where: { id } });
    if (!p) throw notFound('Payment');
    if (input.methodOther !== undefined && p.method !== 'OTHER') {
      throw new AppError('VALIDATION_FAILED', 'Only "Other" payments have a method description', 400, { fieldErrors: { methodOther: 'Not an "Other" payment' } });
    }
    const { before, after, changed } = diff(p, input);
    if (!changed.length) return this.get(id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.payment.update({ where: { id }, data: input });
      await this.audit.log({ action: 'payment.updated', ...this.auditTarget(p), summary: `Corrected ${p.receiptNumber} (${changed.join(', ')})`, before, after }, tx);
    });
    return this.get(id);
  }

  /** A payment recorded by mistake. Memberships it paid for owe that amount again. */
  async reverse(id: string, reason: string) {
    await this.prisma.db.$transaction(async (tx) => {
      const p = await this.lockAndLoad(tx, id);
      if (p.status === 'REVERSED') throw new AppError('ALREADY_REVERSED', 'This payment was already reversed');
      const money = paymentMoney(p);
      if (money.refunded) throw new AppError('HAS_REFUNDS', `${formatMoney(money.refunded, p.currency)} of this payment was refunded — it cannot be reversed`);
      if (money.pendingRefunds) throw new AppError('HAS_PENDING_REFUNDS', 'Approve or reject the refund requests on this payment first');
      await tx.payment.update({ where: { id }, data: { status: 'REVERSED', reversedAt: new Date(), reversedById: ctx().userId, reversalReason: reason } });
      await this.ledger.recompute(tx, p.allocations.map((a) => a.subscriptionId));
      await this.audit.log(
        {
          action: 'payment.reversed',
          ...this.auditTarget(p),
          summary: `Reversed payment ${p.receiptNumber} of ${formatMoney(p.amount, p.currency)}` + (money.allocated ? ` (${formatMoney(money.allocated, p.currency)} is owed again)` : ''),
          before: { status: 'COMPLETED' },
          after: { status: 'REVERSED', paymentId: p.id },
          reason,
        },
        tx,
      );
    });
    return this.get(id);
  }

  /** Put this payment's credit towards memberships. */
  async allocate(id: string, input: z.infer<typeof allocatePaymentSchema>) {
    await this.prisma.db.$transaction(async (tx) => {
      const p = await this.lockAndLoad(tx, id);
      if (p.status !== 'COMPLETED') throw new AppError('PAYMENT_REVERSED', 'This payment was reversed');
      const done = input.auto ? await this.ledger.autoAllocate(tx, payerOf(p), [p.id]) : (await this.ledger.allocate(tx, p, input.allocations!), input.allocations!);
      if (!done.length) throw new AppError('NOTHING_TO_ALLOCATE', paymentMoney(p).allocatable ? 'Nothing is owed by this payer' : 'This payment has no credit left');
      const total = done.reduce((s, a) => s + a.amount, 0);
      await this.audit.log(
        { action: 'payment.allocated', ...this.auditTarget(p), summary: `Put ${formatMoney(total, p.currency)} of ${p.receiptNumber} towards ${done.length} membership(s)`, after: { paymentId: p.id, allocations: done } },
        tx,
      );
    });
    return this.get(id);
  }

  /** Take money off a membership (wrong membership, or before a refund); it becomes credit. */
  async unallocate(id: string, input: z.infer<typeof unallocatePaymentSchema>) {
    await this.prisma.db.$transaction(async (tx) => {
      const p = await this.lockAndLoad(tx, id);
      if (p.status !== 'COMPLETED') throw new AppError('PAYMENT_REVERSED', 'This payment was reversed');
      const taken = await this.ledger.unallocate(tx, p, input.subscriptionId, input.amount);
      await this.audit.log(
        {
          action: 'payment.unallocated',
          ...this.auditTarget(p),
          summary: `Moved ${formatMoney(taken, p.currency)} of ${p.receiptNumber} off a membership to credit`,
          after: { paymentId: p.id, subscriptionId: input.subscriptionId, amount: taken },
          reason: input.reason,
        },
        tx,
      );
    });
    return this.get(id);
  }

  /** Settle a payer's unpaid memberships from all their credit. */
  async applyCredit(input: { memberId?: string; billingAccountId?: string }) {
    const { payer, name } = await this.resolvePayer(input);
    const done = await this.prisma.db.$transaction(async (tx) => {
      const d = await this.ledger.autoAllocate(tx, payer);
      if (d.length) {
        const total = d.reduce((s, a) => s + a.amount, 0);
        await this.audit.log(
          {
            action: 'payment.credit_applied',
            entityType: payer.billingAccountId ? 'BillingAccount' : 'Member',
            entityId: payer.billingAccountId ?? payer.memberId,
            summary: `Applied ${formatMoney(total, currentTenant().currency)} of ${name}'s credit to ${new Set(d.map((x) => x.subscriptionId)).size} membership(s)`,
            after: { allocations: d },
          },
          tx,
        );
      }
      return d;
    });
    return { allocations: done, applied: done.reduce((s, a) => s + a.amount, 0), ...(await this.payerFigures(payer)) };
  }

  // ---------- Balances ----------

  /**
   * What the payer's credit would do for a new sale of `price`: what they already owe is
   * settled first, then the new membership. Credit kept for a pending refund is not usable.
   */
  async creditOutlook(payer: Payer, price: number) {
    const currency = currentTenant().currency;
    const payerWhere: Prisma.PaymentWhereInput = payer.billingAccountId ? { billingAccountId: payer.billingAccountId } : { memberId: payer.memberId };
    const [payments, subs] = await Promise.all([
      this.prisma.db.payment.findMany({ where: { ...payerWhere, status: 'COMPLETED', currency }, include: WITH_MONEY }),
      this.prisma.db.subscription.findMany({ where: { ...payerSubscriptions(payer), status: { not: 'CANCELLED' }, currency } }),
    ]);
    const available = payments.reduce((s, p) => s + paymentMoney(p).allocatable, 0);
    const alreadyOwed = subs.reduce((s, x) => s + owedOn(x), 0);
    const toAlreadyOwed = Math.min(available, alreadyOwed);
    const toThis = Math.min(available - toAlreadyOwed, price);
    return { available, alreadyOwed, toAlreadyOwed, toThis, left: available - toAlreadyOwed - toThis };
  }


  /**
   * Money position of one payer:
   *  due      total price of their (non-cancelled) memberships
   *  received net payments (payments − completed refunds)
   *  paid     what is paying for memberships; owed = due − paid
   *  credit   received but not paying for anything yet
   *  balance  due − received (positive = owes, negative = in credit)
   */
  async payerFigures(payer: Payer) {
    const payerWhere: Prisma.PaymentWhereInput = payer.billingAccountId ? { billingAccountId: payer.billingAccountId } : { memberId: payer.memberId };
    const [pay, ref, pending, subs] = await Promise.all([
      this.prisma.db.payment.aggregate({ where: { ...payerWhere, status: 'COMPLETED' }, _sum: { amount: true } }),
      this.prisma.db.paymentRefund.aggregate({ where: { status: 'COMPLETED', payment: { ...payerWhere, status: 'COMPLETED' } }, _sum: { amount: true } }),
      this.prisma.db.paymentRefund.aggregate({ where: { status: 'REQUESTED', payment: payerWhere }, _sum: { amount: true } }),
      this.prisma.db.subscription.aggregate({ where: { ...payerSubscriptions(payer), status: { not: 'CANCELLED' } }, _sum: { price: true, amountPaid: true } }),
    ]);
    const due = subs._sum.price ?? 0;
    const paid = subs._sum.amountPaid ?? 0;
    const received = (pay._sum.amount ?? 0) - (ref._sum.amount ?? 0);
    return { due, received, paid, owed: due - paid, credit: received - paid, pendingRefunds: pending._sum.amount ?? 0, balance: due - received };
  }

  // ---------- Listing ----------

  /** Ids of completed payments that still hold credit (raw SQL: explicit tenant filter). */
  private async idsWithCredit(): Promise<string[]> {
    const rows = await this.prisma.system.$queryRaw<{ id: string }[]>`
      SELECT p.id FROM payments p
      WHERE p."tenantId" = ${currentTenant().id}::uuid AND p.status = 'COMPLETED'
        AND p.amount
          - COALESCE((SELECT SUM(r.amount) FROM payment_refunds r WHERE r."paymentId" = p.id AND r.status = 'COMPLETED'), 0)
          - COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a."paymentId" = p.id), 0)
          + COALESCE((SELECT SUM(x.amount) FROM payment_refund_allocations x JOIN payment_refunds r ON r.id = x."refundId" WHERE r."paymentId" = p.id), 0)
          > 0`;
    return rows.map((r) => r.id);
  }

  /** The list's filters: `base` (who / what / how) and `where` (+ status and paid date). */
  private async filters(q: z.infer<typeof paymentListQuerySchema>) {
    const tz = currentTenant().timezone;
    const range =
      q.from || q.to ? { ...(q.from ? { gte: zonedDayStart(q.from, tz) } : {}), ...(q.to ? { lt: zonedDayStart(addDays(q.to, 1), tz) } : {}) } : undefined;
    const base: Prisma.PaymentWhereInput = {
      ...(q.memberId ? { memberId: q.memberId } : {}),
      ...(q.billingAccountId ? { billingAccountId: q.billingAccountId } : {}),
      ...(q.subscriptionId ? { allocations: { some: { subscriptionId: q.subscriptionId } } } : {}),
      ...(q.branchId ? { branchId: q.branchId } : {}),
      ...(q.method ? { method: q.method } : {}),
      ...(q.q ? { OR: [{ receiptNumber: { contains: q.q, mode: 'insensitive' } }, { reference: { contains: q.q, mode: 'insensitive' } }] } : {}),
      ...(q.hasCredit !== undefined ? { id: q.hasCredit ? { in: await this.idsWithCredit() } : { notIn: await this.idsWithCredit() } } : {}),
    };
    const where: Prisma.PaymentWhereInput = { ...base, ...(q.includeReversed ? {} : { status: 'COMPLETED' }), ...(range ? { paidAt: range } : {}) };
    return { tz, range, base, where };
  }

  /** Spreadsheet of payments with the list's filters (up to 20,000, newest first). Amounts in currency units. */
  async exportCsv(q: z.infer<typeof paymentListQuerySchema>): Promise<string> {
    const { tz, where } = await this.filters(q);
    const rows = await this.prisma.db.payment.findMany({ where, include: FULL, orderBy: { paidAt: 'desc' }, take: 20_000 });
    const names = await this.staffNames(rows.flatMap((r) => [r.recordedById, r.reversedById]));
    const money = (minor: number, currency: string) => fromMinorUnits(minor, currency);
    const header = [
      'Receipt', 'Paid at', 'Date', 'Payer type', 'Payer', 'Member ID', 'Amount', 'Currency', 'Method', 'Reference',
      'Status', 'On memberships', 'Credit', 'Refunded', 'Memberships', 'Branch', 'Recorded by', 'Reversal reason', 'Notes',
    ];
    const lines = rows.map((r) => {
      const p = this.present(r, names);
      return [
        p.receiptNumber, toZonedIso(r.paidAt, tz), dateInTimezone(r.paidAt, tz), p.payer.type === 'ACCOUNT' ? 'Account' : 'Member', p.payer.name,
        p.payer.type === 'MEMBER' ? p.payer.memberNumber : '', money(p.amount, p.currency), p.currency,
        p.method === 'OTHER' && p.methodOther ? p.methodOther : PAYMENT_METHOD_LABELS[p.method], p.reference, p.status,
        money(p.allocated, p.currency), money(p.unallocated, p.currency), money(p.refunded, p.currency),
        p.allocations.map((a) => `${a.member.fullName}: ${a.planName}`).join('; '), p.branch?.name ?? '', p.recordedBy ?? '', p.reversalReason, p.notes,
      ];
    });
    await this.audit.log({
      action: 'payment.exported',
      entityType: 'Payment',
      summary: `Exported ${rows.length} payments${q.from || q.to ? ` (${q.from ?? '…'} → ${q.to ?? '…'})` : ''}`,
    });
    return toCsv([header, ...lines]);
  }

  async list(q: z.infer<typeof paymentListQuerySchema>) {
    const { tz, range, base, where } = await this.filters(q);
    // Totals over a range are revenue (reports.view). Without it staff get today's totals only (the
    // cash drawer), with the same filters. One payer's own history is not revenue, so it keeps the range.
    const onePayer = !!(q.memberId || q.billingAccountId || q.subscriptionId);
    const scope: 'range' | 'today' = hasPermission('reports.view') || onePayer ? 'range' : 'today';
    const today = gymToday();
    const totalsRange = scope === 'today' ? { gte: zonedDayStart(today, tz), lt: zonedDayStart(addDays(today, 1), tz) } : range;
    const [rows, total, received, refunded] = await Promise.all([
      this.prisma.db.payment.findMany({ where, include: FULL, orderBy: { paidAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.db.payment.count({ where }),
      this.prisma.db.payment.aggregate({ where: { ...base, status: 'COMPLETED', ...(totalsRange ? { paidAt: totalsRange } : {}) }, _sum: { amount: true } }),
      // Refunds count on the day the money went back.
      this.prisma.db.paymentRefund.aggregate({
        where: { status: 'COMPLETED', payment: base, ...(totalsRange ? { refundedAt: totalsRange } : {}) },
        _sum: { amount: true },
      }),
    ]);
    const names = await this.staffNames(rows.flatMap((r) => [r.recordedById, r.reversedById]));
    const r = received._sum.amount ?? 0;
    const f = refunded._sum.amount ?? 0;
    return {
      items: rows.map((p) => {
        const full = this.present(p, names);
        return { ...full, planName: full.allocations.map((a) => a.planName).join(', ') || null };
      }),
      total,
      page: q.page,
      pageSize: q.pageSize,
      totals: {
        received: r,
        refunded: f,
        net: r - f,
        scope,
        /** Days the totals cover; null = open-ended (no from / to). */
        from: scope === 'today' ? today : (q.from ?? null),
        to: scope === 'today' ? today : (q.to ?? null),
      },
    };
  }
}
