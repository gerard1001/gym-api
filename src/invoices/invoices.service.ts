import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type Subscription } from '@prisma/client';
import type { z } from 'zod';
import {
  addDays,
  formatMoney,
  type CalendarDate,
  type InvoiceState,
  type InvoiceStatus,
  type createInvoiceSchema,
  type invoiceListQuerySchema,
  type payInvoiceSchema,
  type updateInvoiceSchema,
} from '../shared';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { zonedDayStart } from '../common/tz';
import { BranchesService } from '../branches/branches.service';
import { LedgerService, owedOn, payerSubscriptions, type Payer } from '../payments/ledger.service';
import { PaymentsService } from '../payments/payments.service';

type CreateInput = z.infer<typeof createInvoiceSchema>;
type UpdateInput = z.infer<typeof updateInvoiceSchema>;

const FULL = {
  member: { select: { id: true, memberNumber: true, fullName: true, phone: true, email: true, address: true } },
  billingAccount: { select: { id: true, name: true, payerType: true, contactName: true, contactPhone: true, contactEmail: true, address: true } },
  branch: { select: { id: true, name: true } },
  lines: {
    where: {},
    orderBy: { sortOrder: 'asc' as const },
    include: {
      subscription: {
        select: { id: true, status: true, startDate: true, endDate: true, price: true, amountPaid: true, member: { select: { id: true, memberNumber: true, fullName: true } } },
      },
    },
  },
  allocations: {
    include: {
      refundAllocations: true,
      payment: { select: { id: true, receiptNumber: true, paidAt: true, method: true, status: true } },
    },
  },
} satisfies Prisma.InvoiceInclude;
type FullInvoice = Prisma.InvoiceGetPayload<{ include: typeof FULL }>;

/** Status as staff read it: OVERDUE is derived from the due date, never stored. */
export function invoiceState(i: { status: InvoiceStatus; dueDate: Date | null }, today: CalendarDate): InvoiceState {
  const due = fromDbDate(i.dueDate);
  if ((i.status === 'ISSUED' || i.status === 'PARTIALLY_PAID') && due && due < today) return 'OVERDUE';
  return i.status;
}

const payerOfInvoice = (i: { memberId: string | null; billingAccountId: string | null }): Payer =>
  i.billingAccountId ? { billingAccountId: i.billingAccountId } : { memberId: i.memberId! };

/**
 * Invoices bill memberships to whoever pays for them — the monthly list for a company or a group
 * organiser, or a member who needs a document for their employer. An invoice is a document over
 * memberships: paying the memberships (by any payment) pays the invoice, and the invoice's
 * amountPaid/status follow automatically. Lines are snapshots; to change an issued invoice, void
 * it and issue a new one.
 */
@Injectable()
export class InvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly payments: PaymentsService,
    private readonly branches: BranchesService,
  ) {}

  // ---------- Presenting ----------

  present(i: FullInvoice, today = gymToday()) {
    const lines = i.lines.filter((l) => l.active || i.status === 'VOID');
    const byPayment = new Map<string, { id: string; receiptNumber: string; paidAt: Date; method: string; status: string; amount: number }>();
    for (const a of i.allocations) {
      const net = a.amount - a.refundAllocations.reduce((s, x) => s + x.amount, 0);
      const row = byPayment.get(a.paymentId) ?? { ...a.payment, amount: 0 };
      if (a.payment.status === 'COMPLETED') row.amount += net;
      byPayment.set(a.paymentId, row);
    }
    const state = invoiceState(i, today);
    const due = fromDbDate(i.dueDate);
    return {
      id: i.id,
      invoiceNumber: i.invoiceNumber,
      status: i.status,
      /** status, or OVERDUE when issued, unpaid and past the due date. */
      state,
      daysOverdue: state === 'OVERDUE' && due ? Math.round((Date.parse(today) - Date.parse(due)) / 86_400_000) : 0,
      billTo: i.billingAccount
        ? { type: 'ACCOUNT' as const, id: i.billingAccount.id, name: i.billingAccount.name }
        : { type: 'MEMBER' as const, id: i.member!.id, name: i.member!.fullName, memberNumber: i.member!.memberNumber },
      member: i.member,
      billingAccount: i.billingAccount,
      branch: i.branch,
      periodStart: fromDbDate(i.periodStart),
      periodEnd: fromDbDate(i.periodEnd),
      issuedAt: i.issuedAt,
      dueDate: due,
      subtotal: i.subtotal,
      discountTotal: i.discountTotal,
      taxTotal: i.taxTotal,
      total: i.total,
      amountPaid: i.amountPaid,
      balance: i.status === 'VOID' ? 0 : i.total - i.amountPaid,
      currency: i.currency,
      notes: i.notes,
      lines: lines.map((l) => ({
        id: l.id,
        subscriptionId: l.subscriptionId,
        itemName: l.itemName,
        description: l.description,
        member: l.subscription?.member ?? null,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountAmount: l.discountAmount,
        taxAmount: l.taxAmount,
        lineTotal: l.lineTotal,
        paid: l.subscription ? Math.min(l.subscription.amountPaid, l.lineTotal) : 0,
        subscriptionStatus: l.subscription?.status ?? null,
      })),
      /** Payments made against this invoice. Payments to its memberships made elsewhere also count in amountPaid. */
      payments: [...byPayment.values()],
      voidedAt: i.voidedAt,
      voidReason: i.voidReason,
      createdAt: i.createdAt,
      updatedAt: i.updatedAt,
    };
  }

  private load(tx: ScopedTx | PrismaService['db'], id: string) {
    return tx.invoice.findUnique({ where: { id }, include: FULL });
  }

  async get(id: string) {
    const i = await this.load(this.prisma.db, id);
    if (!i) throw notFound('Invoice');
    return this.present(i);
  }

  /** Everything a printed / PDF / WhatsApp invoice needs. */
  async document(id: string) {
    const inv = await this.get(id);
    if (inv.status === 'DRAFT') throw new AppError('INVOICE_NOT_ISSUED', 'Issue the invoice before sending it');
    const t = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: currentTenant().id } });
    const fmt = (n: number) => formatMoney(n, inv.currency);
    const to = inv.billingAccount
      ? { name: inv.billingAccount.name, contactName: inv.billingAccount.contactName, phone: inv.billingAccount.contactPhone, email: inv.billingAccount.contactEmail, address: inv.billingAccount.address }
      : { name: inv.member!.fullName, contactName: null, phone: inv.member!.phone, email: inv.member!.email, address: inv.member!.address };
    return {
      gym: { name: t.name, address: t.address, phone: t.phone, email: t.email, logoUrl: t.logoPath ? `/api/files/${t.logoPath}` : null, brandColor: t.brandColor },
      invoiceNumber: inv.invoiceNumber,
      state: inv.state,
      issuedOn: inv.issuedAt ? inv.issuedAt.toISOString() : null,
      dueDate: inv.dueDate,
      period: inv.periodStart || inv.periodEnd ? { start: inv.periodStart, end: inv.periodEnd } : null,
      billTo: to,
      lines: inv.lines.map((l) => ({ ...l, unitPriceLabel: fmt(l.unitPrice), lineTotalLabel: fmt(l.lineTotal) })),
      subtotal: inv.subtotal,
      discountTotal: inv.discountTotal,
      taxTotal: inv.taxTotal,
      total: inv.total,
      amountPaid: inv.amountPaid,
      balance: inv.balance,
      labels: { subtotal: fmt(inv.subtotal), discountTotal: fmt(inv.discountTotal), total: fmt(inv.total), amountPaid: fmt(inv.amountPaid), balance: fmt(inv.balance) },
      currency: inv.currency,
      notes: inv.notes,
      voidReason: inv.voidReason,
    };
  }

  async list(q: z.infer<typeof invoiceListQuerySchema>) {
    const tenant = currentTenant();
    const today = gymToday();
    const unpaid = { status: { in: ['ISSUED', 'PARTIALLY_PAID'] as ('ISSUED' | 'PARTIALLY_PAID')[] } };
    const range =
      q.from || q.to
        ? { ...(q.from ? { gte: zonedDayStart(q.from, tenant.timezone) } : {}), ...(q.to ? { lt: zonedDayStart(addDays(q.to, 1), tenant.timezone) } : {}) }
        : undefined;
    const where: Prisma.InvoiceWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.open ? unpaid : {}),
      ...(q.overdue ? { ...unpaid, dueDate: { lt: toDbDate(today) } } : {}),
      ...(q.billingAccountId ? { billingAccountId: q.billingAccountId } : {}),
      ...(q.memberId ? { memberId: q.memberId } : {}),
      ...(q.q ? { invoiceNumber: { contains: q.q, mode: 'insensitive' } } : {}),
      ...(range ? { issuedAt: range } : {}),
    };
    const [rows, total, open, overdue] = await Promise.all([
      this.prisma.db.invoice.findMany({
        where,
        include: FULL,
        orderBy: [{ issuedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.db.invoice.count({ where }),
      this.prisma.db.invoice.aggregate({ where: unpaid, _sum: { total: true, amountPaid: true }, _count: { _all: true } }),
      this.prisma.db.invoice.aggregate({ where: { ...unpaid, dueDate: { lt: toDbDate(today) } }, _sum: { total: true, amountPaid: true }, _count: { _all: true } }),
    ]);
    const sum = (a: typeof open) => ({ count: a._count._all, amount: (a._sum.total ?? 0) - (a._sum.amountPaid ?? 0) });
    return {
      items: rows.map(({ lines, ...i }) => {
        const p = this.present({ ...i, lines }, today);
        const { lines: l, ...rest } = p;
        return { ...rest, lineCount: l.length };
      }),
      total,
      page: q.page,
      pageSize: q.pageSize,
      /** Across all invoices (not just this page / filter). */
      totals: { open: sum(open), overdue: sum(overdue) },
    };
  }

  // ---------- Building ----------

  private async resolvePayer(input: { memberId?: string | null; billingAccountId?: string | null }) {
    if (input.billingAccountId) {
      const a = await this.prisma.db.billingAccount.findUnique({ where: { id: input.billingAccountId } });
      if (!a) throw new AppError('BILLING_ACCOUNT_NOT_FOUND', 'Billing account not found', HttpStatus.NOT_FOUND, { fieldErrors: { billingAccountId: 'Not found' } });
      return { payer: { billingAccountId: a.id } as Payer, name: a.name, branchId: null as string | null };
    }
    const m = await this.prisma.db.member.findUnique({ where: { id: input.memberId! } });
    if (!m) throw notFound('Member');
    if (m.mergedIntoId) throw new AppError('MEMBER_MERGED', `${m.fullName} was merged into another member`, HttpStatus.BAD_REQUEST, { mergedIntoId: m.mergedIntoId });
    return { payer: { memberId: m.id } as Payer, name: m.fullName, branchId: m.branchId };
  }

  /** The payer's unpaid memberships that are not on a live invoice (optionally starting in the period). */
  private async invoiceable(tx: ScopedTx, payer: Payer, period: { start?: string | null; end?: string | null }) {
    const subs = await tx.subscription.findMany({
      where: {
        ...payerSubscriptions(payer),
        status: { not: 'CANCELLED' },
        invoiceLines: { none: { active: true } },
        ...(period.start || period.end
          ? { startDate: { ...(period.start ? { gte: toDbDate(period.start) } : {}), ...(period.end ? { lte: toDbDate(period.end) } : {}) } }
          : {}),
      },
      orderBy: [{ startDate: 'asc' }, { createdAt: 'asc' }],
    });
    return subs.filter((s) => owedOn(s) > 0).map((s) => s.id);
  }

  /** Validate (under lock) and add memberships as lines. Recalculates totals. */
  private async addLinesInTx(tx: ScopedTx, invoice: { id: string; currency: string; memberId: string | null; billingAccountId: string | null }, subscriptionIds: string[]) {
    await this.ledger.lockSubscriptions(tx, subscriptionIds);
    const subs = await tx.subscription.findMany({
      where: { id: { in: subscriptionIds } },
      include: {
        member: { select: { fullName: true, memberNumber: true } },
        invoiceLines: { where: { active: true }, include: { invoice: { select: { id: true, invoiceNumber: true, status: true } } } },
      },
    });
    const payer = payerOfInvoice(invoice);
    const existing = await tx.invoiceLine.count({ where: { invoiceId: invoice.id } });
    for (const [i, id] of subscriptionIds.entries()) {
      const s = subs.find((x) => x.id === id);
      this.ledger.assertTarget(payer, s, invoice.currency, `subscriptionIds.${i}`, id);
      const live = s.invoiceLines[0];
      if (live) {
        throw new AppError(
          'ALREADY_INVOICED',
          `${s.member.fullName}'s ${s.planName} is already on ${live.invoice.invoiceNumber ?? 'a draft invoice'}`,
          HttpStatus.CONFLICT,
          { subscriptionId: id, invoiceId: live.invoice.id, fieldErrors: { [`subscriptionIds.${i}`]: 'Already invoiced' } },
        );
      }
    }
    await tx.invoiceLine.createMany({
      data: subscriptionIds.map((id, n) => {
        const s = subs.find((x) => x.id === id)!;
        return { tenantId: currentTenant().id, invoiceId: invoice.id, ...lineFor(s), sortOrder: existing + n };
      }),
    });
    await this.recalcTotals(tx, invoice.id);
  }

  /** Totals from the active lines, then the paid cache. */
  private async recalcTotals(tx: ScopedTx, invoiceId: string) {
    const lines = await tx.invoiceLine.findMany({ where: { invoiceId, active: true } });
    const subtotal = lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
    const discountTotal = lines.reduce((s, l) => s + l.discountAmount, 0);
    const taxTotal = lines.reduce((s, l) => s + l.taxAmount, 0);
    await tx.invoice.update({ where: { id: invoiceId }, data: { subtotal, discountTotal, taxTotal, total: subtotal - discountTotal + taxTotal, amountPaid: 0 } });
    await this.ledger.recomputeInvoices(tx, { invoiceIds: [invoiceId] });
  }

  private async nextNumber(tx: ScopedTx) {
    const { invoiceSeq } = await tx.tenant.update({ where: { id: currentTenant().id }, data: { invoiceSeq: { increment: 1 } }, select: { invoiceSeq: true } });
    return `INV${String(invoiceSeq).padStart(6, '0')}`;
  }

  private async issueInTx(tx: ScopedTx, invoiceId: string, dueDate?: string | null) {
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { lines: { where: { active: true }, include: { subscription: true } } } });
    if (!inv.lines.length) throw new AppError('INVOICE_EMPTY', 'Add at least one membership before issuing');
    const cancelled = inv.lines.find((l) => l.subscription?.status === 'CANCELLED');
    if (cancelled) throw new AppError('LINE_CANCELLED', `"${cancelled.itemName}" was cancelled — remove it first`);
    const today = gymToday();
    const due = dueDate ?? fromDbDate(inv.dueDate) ?? addDays(today, 7);
    const number = await this.nextNumber(tx);
    await tx.invoice.update({ where: { id: invoiceId }, data: { status: 'ISSUED', invoiceNumber: number, issuedAt: new Date(), dueDate: toDbDate(due) } });
    await this.ledger.recomputeInvoices(tx, { invoiceIds: [invoiceId] });
    return number;
  }

  private target(i: { memberId: string | null; billingAccountId: string | null }) {
    return i.billingAccountId ? { entityType: 'BillingAccount', entityId: i.billingAccountId } : { entityType: 'Member', entityId: i.memberId };
  }

  /**
   * Create an invoice inside the caller's transaction (also used by group sales).
   * Returns the invoice id and its number when issued.
   */
  async createInTx(
    tx: ScopedTx,
    payer: Payer,
    payerName: string,
    subscriptionIds: string[],
    opts: { issue: boolean; dueDate?: string | null; periodStart?: string | null; periodEnd?: string | null; notes?: string | null; branchId?: string | null },
  ) {
    const tenant = currentTenant();
    if (opts.dueDate && opts.dueDate < gymToday()) {
      throw new AppError('VALIDATION_FAILED', 'Due date is in the past', 400, { fieldErrors: { dueDate: 'In the past' } });
    }
    const inv = await tx.invoice.create({
      data: {
        tenantId: tenant.id,
        memberId: payer.memberId ?? null,
        billingAccountId: payer.billingAccountId ?? null,
        branchId: opts.branchId ?? null,
        currency: tenant.currency,
        periodStart: opts.periodStart ? toDbDate(opts.periodStart) : null,
        periodEnd: opts.periodEnd ? toDbDate(opts.periodEnd) : null,
        dueDate: opts.dueDate ? toDbDate(opts.dueDate) : null,
        notes: opts.notes ?? null,
        createdById: ctx().userId ?? null,
      },
    });
    await this.addLinesInTx(tx, inv, subscriptionIds);
    const number = opts.issue ? await this.issueInTx(tx, inv.id, opts.dueDate) : null;
    const fresh = await tx.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    await this.audit.log(
      {
        action: opts.issue ? 'invoice.issued' : 'invoice.drafted',
        ...this.target(fresh),
        summary: `${opts.issue ? `Issued invoice ${number}` : 'Drafted an invoice'} to ${payerName}: ${subscriptionIds.length} membership(s), ${formatMoney(fresh.total, fresh.currency)}`,
        after: { invoiceId: inv.id, invoiceNumber: number, total: fresh.total, subscriptionIds },
      },
      tx,
    );
    return { id: inv.id, invoiceNumber: number };
  }

  async create(input: CreateInput) {
    const { payer, name, branchId: payerBranch } = await this.resolvePayer(input);
    const branchId = input.branchId ? (await this.branches.assertBranch(input.branchId)).id : payerBranch;
    const id = await this.mapRace(() =>
      this.prisma.db.$transaction(async (tx) => {
        const ids = input.subscriptionIds ?? (await this.invoiceable(tx, payer, { start: input.periodStart, end: input.periodEnd }));
        if (!ids.length) {
          throw new AppError('NOTHING_TO_INVOICE', `${name} has no unpaid memberships that are not already invoiced${input.periodStart || input.periodEnd ? ' in that period' : ''}`);
        }
        return (await this.createInTx(tx, payer, name, ids, { ...input, branchId })).id;
      }),
    );
    return this.get(id);
  }

  /** Two desks invoicing the same membership at once: the partial unique index stops the second. */
  private async mapRace<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new AppError('ALREADY_INVOICED', 'One of these memberships was just put on another invoice', HttpStatus.CONFLICT);
      }
      throw e;
    }
  }

  // ---------- Changing ----------

  private async lockInvoice(tx: ScopedTx, id: string) {
    await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${id}::uuid AND "tenantId" = ${currentTenant().id}::uuid FOR UPDATE`;
    const i = await tx.invoice.findUnique({ where: { id } });
    if (!i) throw notFound('Invoice');
    return i;
  }

  private draftOnly(i: { status: string }) {
    if (i.status !== 'DRAFT') throw new AppError('INVOICE_ISSUED', 'Issued invoices cannot change — void it and issue a new one', HttpStatus.CONFLICT);
  }

  async update(id: string, input: UpdateInput) {
    await this.prisma.db.$transaction(async (tx) => {
      const i = await this.lockInvoice(tx, id);
      if (i.status === 'VOID') throw new AppError('INVOICE_VOID', 'This invoice was voided');
      if (i.status !== 'DRAFT') {
        const locked = (['periodStart', 'periodEnd', 'branchId'] as const).filter((k) => input[k] !== undefined);
        if (locked.length) throw new AppError('INVOICE_ISSUED', `On an issued invoice only the due date and notes can change (not ${locked.join(', ')})`, HttpStatus.CONFLICT);
      }
      const start = input.periodStart !== undefined ? input.periodStart : fromDbDate(i.periodStart);
      const end = input.periodEnd !== undefined ? input.periodEnd : fromDbDate(i.periodEnd);
      if (start && end && end < start) throw new AppError('VALIDATION_FAILED', 'End must be on or after the start', 400, { fieldErrors: { periodEnd: 'Before start' } });
      if (input.branchId) await this.branches.assertBranch(input.branchId);
      const current = { ...i, periodStart: fromDbDate(i.periodStart), periodEnd: fromDbDate(i.periodEnd), dueDate: fromDbDate(i.dueDate) };
      const { before, after, changed } = diff(current, input as Partial<typeof current>);
      if (!changed.length) return;
      const data: Prisma.InvoiceUncheckedUpdateInput = {};
      if (input.notes !== undefined) data.notes = input.notes;
      if (input.branchId !== undefined) data.branchId = input.branchId;
      for (const k of ['periodStart', 'periodEnd', 'dueDate'] as const) if (input[k] !== undefined) data[k] = input[k] ? toDbDate(input[k]!) : null;
      await tx.invoice.update({ where: { id }, data });
      await this.audit.log({ action: 'invoice.updated', ...this.target(i), summary: `Updated ${i.invoiceNumber ?? 'draft invoice'} (${changed.join(', ')})`, before, after }, tx);
    });
    return this.get(id);
  }

  async addLines(id: string, subscriptionIds: string[]) {
    await this.mapRace(() =>
      this.prisma.db.$transaction(async (tx) => {
        const i = await this.lockInvoice(tx, id);
        this.draftOnly(i);
        await this.addLinesInTx(tx, i, subscriptionIds);
      }),
    );
    return this.get(id);
  }

  async removeLine(id: string, lineId: string) {
    await this.prisma.db.$transaction(async (tx) => {
      const i = await this.lockInvoice(tx, id);
      this.draftOnly(i);
      const line = await tx.invoiceLine.findFirst({ where: { id: lineId, invoiceId: id } });
      if (!line) throw notFound('Invoice line');
      await tx.invoiceLine.delete({ where: { id: lineId } });
      await this.recalcTotals(tx, id);
    });
    return this.get(id);
  }

  async issue(id: string, dueDate?: string) {
    if (dueDate && dueDate < gymToday()) throw new AppError('VALIDATION_FAILED', 'Due date is in the past', 400, { fieldErrors: { dueDate: 'In the past' } });
    await this.prisma.db.$transaction(async (tx) => {
      const i = await this.lockInvoice(tx, id);
      this.draftOnly(i);
      const number = await this.issueInTx(tx, id, dueDate);
      const fresh = await tx.invoice.findUniqueOrThrow({ where: { id } });
      await this.audit.log(
        { action: 'invoice.issued', ...this.target(i), summary: `Issued invoice ${number} for ${formatMoney(fresh.total, fresh.currency)}`, after: { invoiceId: id, invoiceNumber: number, dueDate: fromDbDate(fresh.dueDate) } },
        tx,
      );
    });
    return this.get(id);
  }

  /** Cancel the document. Payments stay on the memberships; they can be put on a new invoice. */
  async void(id: string, reason: string) {
    await this.prisma.db.$transaction(async (tx) => {
      const i = await this.lockInvoice(tx, id);
      if (i.status === 'DRAFT') throw new AppError('INVOICE_DRAFT', 'Drafts are deleted, not voided');
      if (i.status === 'VOID') throw new AppError('INVOICE_VOID', 'This invoice was already voided');
      await tx.invoiceLine.updateMany({ where: { invoiceId: id }, data: { active: false } });
      await tx.invoice.update({ where: { id }, data: { status: 'VOID', voidedAt: new Date(), voidedById: ctx().userId ?? null, voidReason: reason } });
      await this.audit.log(
        { action: 'invoice.voided', ...this.target(i), summary: `Voided invoice ${i.invoiceNumber} (${formatMoney(i.total, i.currency)})`, before: { status: i.status }, after: { status: 'VOID' }, reason },
        tx,
      );
    });
    return this.get(id);
  }

  async remove(id: string) {
    await this.prisma.db.$transaction(async (tx) => {
      const i = await this.lockInvoice(tx, id);
      this.draftOnly(i);
      await tx.invoice.delete({ where: { id } });
      await this.audit.log({ action: 'invoice.draft_deleted', ...this.target(i), summary: `Deleted a draft invoice (${formatMoney(i.total, i.currency)})`, before: { invoiceId: id } }, tx);
    });
    return { deleted: true };
  }

  // ---------- Paying ----------

  /** Record a payment from the invoice's payer, spread over its memberships; any extra is kept as credit. */
  async pay(id: string, input: z.infer<typeof payInvoiceSchema>, idempotencyKey?: string) {
    const key = idempotencyKey?.trim().slice(0, 100) || null;
    if (key) {
      const existing = await this.prisma.db.payment.findFirst({ where: { idempotencyKey: key } });
      if (existing) {
        const i = await this.prisma.db.invoice.findUnique({ where: { id } });
        const same = i && existing.amount === input.amount && existing.memberId === i.memberId && existing.billingAccountId === i.billingAccountId;
        if (!same) throw new AppError('IDEMPOTENCY_CONFLICT', 'This request key was already used for a different payment', HttpStatus.CONFLICT);
        return { invoice: await this.get(id), payment: await this.payments.get(existing.id), replayed: true };
      }
    }
    const paidAt = input.paidAt ? new Date(input.paidAt) : new Date();
    if (paidAt.getTime() > Date.now() + 5 * 60_000) throw new AppError('VALIDATION_FAILED', 'Payment date cannot be in the future', 400, { fieldErrors: { paidAt: 'In the future' } });
    const paymentId = await this.prisma.db.$transaction(async (tx) => {
      const i = await this.lockInvoice(tx, id);
      if (i.status === 'DRAFT') throw new AppError('INVOICE_NOT_ISSUED', 'Issue the invoice before taking payment on it');
      if (i.status === 'VOID') throw new AppError('INVOICE_VOID', 'This invoice was voided');
      if (i.status === 'PAID') throw new AppError('INVOICE_PAID', `${i.invoiceNumber} is already paid — record a normal payment to keep it as credit`);
      const payer = payerOfInvoice(i);
      const name = i.billingAccountId
        ? (await tx.billingAccount.findUniqueOrThrow({ where: { id: i.billingAccountId } })).name
        : (await tx.member.findUniqueOrThrow({ where: { id: i.memberId! } })).fullName;
      return this.payments.recordInTx(
        tx,
        { payer, amount: input.amount, method: input.method, methodOther: input.methodOther, reference: input.reference, paidAt, notes: input.notes ?? `Invoice ${i.invoiceNumber}`, branchId: i.branchId, idempotencyKey: key },
        { mode: 'invoice', invoiceId: id },
        name,
      );
    });
    return { invoice: await this.get(id), payment: await this.payments.get(paymentId), replayed: false };
  }
}

/** Snapshot line for a membership: list price, discount, what it costs. */
function lineFor(s: Subscription & { member: { fullName: string; memberNumber: string } }) {
  const start = fromDbDate(s.startDate)!;
  const end = fromDbDate(s.endDate)!;
  const option = s.priceOptionName && s.priceOptionName !== s.planName ? ` — ${s.priceOptionName}` : '';
  // A special price above the list price is billed as the unit price (no negative discount).
  const unitPrice = Math.max(s.listPrice, s.price);
  return {
    subscriptionId: s.id,
    itemName: `${s.planName}${option}`.slice(0, 200),
    description: `${s.member.fullName} (${s.member.memberNumber}) · ${start === end ? start : `${start} → ${end}`}`,
    quantity: 1,
    unitPrice,
    discountAmount: unitPrice - s.price,
    taxAmount: 0,
    lineTotal: s.price,
  };
}
