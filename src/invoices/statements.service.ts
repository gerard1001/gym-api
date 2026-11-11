import { Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { dateInTimezone, type CalendarDate, type statementQuerySchema } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppError, notFound } from '../common/errors';
import { currentTenant, gymToday } from '../common/request-context';
import { fromDbDate } from '../common/db-dates';
import { payerSubscriptions, type Payer } from '../payments/ledger.service';
import { invoiceState } from './invoices.service';

type Entry = {
  date: CalendarDate;
  at: Date;
  type: 'CHARGE' | 'PAYMENT' | 'REFUND';
  reference: string | null;
  description: string;
  /** What the payer owes more (memberships, refunds paid out). */
  debit: number;
  /** What the payer paid. */
  credit: number;
};

/**
 * Account statement: memberships charged, payments received and refunds paid out, in date order
 * with a running balance (positive = owes). Cancelled memberships and reversed payments never
 * count, so they are left out. Charges are dated on the day the membership was sold.
 */
@Injectable()
export class StatementsService {
  constructor(private readonly prisma: PrismaService) {}

  async forMember(id: string, q: z.infer<typeof statementQuerySchema>) {
    const m = await this.prisma.db.member.findUnique({ where: { id }, select: { id: true, fullName: true, memberNumber: true, phone: true } });
    if (!m) throw notFound('Member');
    return { payer: { type: 'MEMBER' as const, ...m }, ...(await this.build({ memberId: id }, q)) };
  }

  async forAccount(id: string, q: z.infer<typeof statementQuerySchema>) {
    const a = await this.prisma.db.billingAccount.findUnique({ where: { id }, select: { id: true, name: true, payerType: true, contactName: true, contactPhone: true } });
    if (!a) throw notFound('Billing account');
    return { payer: { type: 'ACCOUNT' as const, ...a }, ...(await this.build({ billingAccountId: id }, q)) };
  }

  private async build(payer: Payer, q: z.infer<typeof statementQuerySchema>) {
    const tenant = currentTenant();
    const tz = tenant.timezone;
    const today = gymToday();
    const to = q.to ?? today;
    const from = q.from ?? `${today.slice(0, 8)}01`;
    if (to < from) throw new AppError('VALIDATION_FAILED', '"to" must be on or after "from"', 400, { fieldErrors: { to: 'Before from' } });
    const payerWhere = payer.billingAccountId ? { billingAccountId: payer.billingAccountId } : { memberId: payer.memberId };

    const [subs, payments, refunds, invoices] = await Promise.all([
      this.prisma.db.subscription.findMany({
        where: { ...payerSubscriptions(payer), status: { not: 'CANCELLED' } },
        select: { id: true, planName: true, priceOptionName: true, price: true, startDate: true, endDate: true, createdAt: true, member: { select: { fullName: true } } },
      }),
      this.prisma.db.payment.findMany({ where: { ...payerWhere, status: 'COMPLETED' }, select: { receiptNumber: true, amount: true, method: true, reference: true, paidAt: true } }),
      this.prisma.db.paymentRefund.findMany({
        where: { status: 'COMPLETED', payment: { ...payerWhere, status: 'COMPLETED' } },
        select: { refundNumber: true, amount: true, refundedAt: true, payment: { select: { receiptNumber: true } } },
      }),
      this.prisma.db.invoice.findMany({
        where: { ...payerWhere, status: { in: ['ISSUED', 'PARTIALLY_PAID'] } },
        select: { id: true, invoiceNumber: true, status: true, dueDate: true, total: true, amountPaid: true },
        orderBy: { dueDate: 'asc' },
      }),
    ]);

    const all: Entry[] = [
      ...subs.map((s) => {
        const start = fromDbDate(s.startDate)!;
        const end = fromDbDate(s.endDate)!;
        const who = payer.billingAccountId ? `${s.member.fullName} — ` : '';
        return {
          date: dateInTimezone(s.createdAt, tz),
          at: s.createdAt,
          type: 'CHARGE' as const,
          reference: null,
          description: `${who}${s.planName}${s.priceOptionName && s.priceOptionName !== s.planName ? ` (${s.priceOptionName})` : ''}, ${start === end ? start : `${start} → ${end}`}`,
          debit: s.price,
          credit: 0,
        };
      }),
      ...payments.map((p) => ({
        date: dateInTimezone(p.paidAt, tz),
        at: p.paidAt,
        type: 'PAYMENT' as const,
        reference: p.receiptNumber,
        description: `Payment (${p.method.replace('_', ' ').toLowerCase()})${p.reference ? ` ${p.reference}` : ''}`,
        debit: 0,
        credit: p.amount,
      })),
      ...refunds.map((r) => ({
        date: dateInTimezone(r.refundedAt!, tz),
        at: r.refundedAt!,
        type: 'REFUND' as const,
        reference: r.refundNumber,
        description: `Refund of ${r.payment.receiptNumber}`,
        debit: r.amount,
        credit: 0,
      })),
    ].sort((a, b) => a.at.getTime() - b.at.getTime());

    const net = (e: Pick<Entry, 'debit' | 'credit'>) => e.debit - e.credit;
    const opening = all.filter((e) => e.date < from).reduce((s, e) => s + net(e), 0);
    let running = opening;
    const entries = all
      .filter((e) => e.date >= from && e.date <= to)
      .map(({ at: _at, ...e }) => {
        running += net(e);
        return { ...e, balance: running };
      });
    const sum = (k: 'debit' | 'credit', t?: Entry['type']) => entries.filter((e) => !t || e.type === t).reduce((s, e) => s + e[k], 0);
    return {
      from,
      to,
      currency: tenant.currency,
      openingBalance: opening,
      entries,
      totals: { charges: sum('debit', 'CHARGE'), payments: sum('credit', 'PAYMENT'), refunds: sum('debit', 'REFUND') },
      /** Positive = owes, negative = in credit. */
      closingBalance: running,
      openInvoices: invoices.map((i) => ({
        id: i.id,
        invoiceNumber: i.invoiceNumber,
        state: invoiceState(i, today),
        dueDate: fromDbDate(i.dueDate),
        total: i.total,
        balance: i.total - i.amountPaid,
      })),
    };
  }
}
