import { HttpStatus, Injectable } from '@nestjs/common';
import type { BillingAccount, Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { billingAccountListQuerySchema, billingAccountSchema, updateBillingAccountSchema } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { currentTenant, gymToday } from '../common/request-context';
import { toDbDate } from '../common/db-dates';
import { ACTIVE_FREEZES, presentSubscription } from '../members/membership.util';

type CreateInput = z.infer<typeof billingAccountSchema>;
type UpdateInput = z.infer<typeof updateBillingAccountSchema>;

const RELATIONS = {
  group: { select: { id: true, name: true, groupType: true, status: true } },
  member: { select: { id: true, memberNumber: true, fullName: true } },
} as const;

/**
 * Billing accounts pay for other people's memberships: a company for its employees, a group
 * organiser for the group, a parent for a child. Subscriptions with a billingAccountId are owed
 * by the account, not the member (they are left out of member balances).
 * The account pays with its own payments (POST /payments with billingAccountId), which settle its
 * oldest unpaid memberships first. Invoices come in a later section.
 */
@Injectable()
export class BillingAccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Money per account (same meaning as a member's): due on non-cancelled subscriptions, received
   * (account payments − completed refunds), paid towards memberships, credit not yet allocated,
   * balance = due − received.
   */
  private async totals(ids: string[]) {
    type Totals = { due: number; received: number; paid: number; owed: number; credit: number; balance: number; subscriptions: number; activeNow: number };
    if (!ids.length) return new Map<string, Totals>();
    const today = toDbDate(gymToday());
    const [sums, active, pays, refunds] = await Promise.all([
      this.prisma.db.subscription.groupBy({
        by: ['billingAccountId'],
        where: { billingAccountId: { in: ids }, status: { not: 'CANCELLED' } },
        _sum: { price: true, amountPaid: true },
        _count: { _all: true },
      }),
      this.prisma.db.subscription.groupBy({
        by: ['billingAccountId'],
        where: { billingAccountId: { in: ids }, status: 'ACTIVE', startDate: { lte: today }, endDate: { gte: today } },
        _count: { _all: true },
      }),
      this.prisma.db.payment.groupBy({ by: ['billingAccountId'], where: { billingAccountId: { in: ids }, status: 'COMPLETED' }, _sum: { amount: true } }),
      this.prisma.db.paymentRefund.findMany({
        where: { status: 'COMPLETED', payment: { billingAccountId: { in: ids }, status: 'COMPLETED' } },
        select: { amount: true, payment: { select: { billingAccountId: true } } },
      }),
    ]);
    const activeBy = new Map(active.map((a) => [a.billingAccountId, a._count._all]));
    const refundedBy = new Map<string, number>();
    for (const r of refunds) refundedBy.set(r.payment.billingAccountId!, (refundedBy.get(r.payment.billingAccountId!) ?? 0) + r.amount);
    return new Map(
      ids.map((id): [string, Totals] => {
        const s = sums.find((x) => x.billingAccountId === id);
        const due = s?._sum.price ?? 0;
        const paid = s?._sum.amountPaid ?? 0;
        const received = (pays.find((x) => x.billingAccountId === id)?._sum.amount ?? 0) - (refundedBy.get(id) ?? 0);
        return [id, { due, received, paid, owed: due - paid, credit: received - paid, balance: due - received, subscriptions: s?._count._all ?? 0, activeNow: activeBy.get(id) ?? 0 }];
      }),
    );
  }

  async list(query: z.infer<typeof billingAccountListQuerySchema>) {
    const where: Prisma.BillingAccountWhereInput = {
      ...(query.includeInactive ? {} : { isActive: true }),
      ...(query.payerType ? { payerType: query.payerType } : {}),
      ...(query.q
        ? { OR: [{ name: { contains: query.q, mode: 'insensitive' } }, { contactName: { contains: query.q, mode: 'insensitive' } }] }
        : {}),
    };
    const rows = await this.prisma.db.billingAccount.findMany({ where, include: RELATIONS, orderBy: [{ isActive: 'desc' }, { name: 'asc' }] });
    const totals = await this.totals(rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, totals: totals.get(r.id)! }));
  }

  async get(id: string) {
    const account = await this.prisma.db.billingAccount.findUnique({ where: { id }, include: RELATIONS });
    if (!account) throw notFound('Billing account');
    const subs = await this.prisma.db.subscription.findMany({
      where: { billingAccountId: id },
      include: { ...ACTIVE_FREEZES, member: { select: { id: true, memberNumber: true, fullName: true } } },
      orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
      take: 200,
    });
    const today = gymToday();
    const totals = (await this.totals([id])).get(id)!;
    const payments = await this.prisma.db.payment.findMany({
      where: { billingAccountId: id },
      orderBy: { paidAt: 'desc' },
      take: 50,
      select: { id: true, receiptNumber: true, amount: true, method: true, reference: true, paidAt: true, status: true },
    });
    return {
      ...account,
      totals,
      payments,
      subscriptions: subs.map(({ member, ...s }) => ({ ...presentSubscription(s, today), member })),
    };
  }

  private async load(id: string) {
    const a = await this.prisma.db.billingAccount.findUnique({ where: { id } });
    if (!a) throw notFound('Billing account');
    return a;
  }

  private async assertUniqueName(name: string, excludeId?: string) {
    const clash = await this.prisma.db.billingAccount.findFirst({
      where: { isActive: true, name: { equals: name, mode: 'insensitive' }, ...(excludeId ? { id: { not: excludeId } } : {}) },
    });
    if (clash) {
      throw new AppError('DUPLICATE_BILLING_ACCOUNT', `An account named "${clash.name}" already exists`, HttpStatus.CONFLICT, {
        fieldErrors: { name: 'Name already used' },
      });
    }
  }

  async create(input: CreateInput) {
    const field = (f: string, code: string, message: string) => new AppError(code, message, HttpStatus.BAD_REQUEST, { fieldErrors: { [f]: message } });
    if (input.payerType === 'MEMBER' && !input.memberId) throw field('memberId', 'VALIDATION_FAILED', 'Choose the member who pays');
    if (input.payerType !== 'MEMBER' && input.memberId) throw field('memberId', 'VALIDATION_FAILED', 'Only a MEMBER payer is linked to a member');
    if (input.payerType === 'GROUP' && !input.groupId) throw field('groupId', 'VALIDATION_FAILED', 'Choose the group');
    if (input.memberId) {
      const m = await this.prisma.db.member.findUnique({ where: { id: input.memberId } });
      if (!m || m.mergedIntoId) throw field('memberId', 'MEMBER_NOT_FOUND', 'Member not found');
    }
    if (input.groupId) {
      const g = await this.prisma.db.memberGroup.findUnique({ where: { id: input.groupId }, include: { billingAccounts: true } });
      if (!g) throw field('groupId', 'GROUP_NOT_FOUND', 'Group not found');
      if (g.billingAccounts.length) {
        throw new AppError('GROUP_HAS_ACCOUNT', `${g.name} already has a billing account (${g.billingAccounts[0].name})`, HttpStatus.CONFLICT, {
          existingId: g.billingAccounts[0].id,
        });
      }
    }
    await this.assertUniqueName(input.name);
    return this.prisma.db.$transaction(async (tx) => {
      const a = await tx.billingAccount.create({ data: { ...input, memberId: input.memberId ?? null, groupId: input.groupId ?? null, tenantId: currentTenant().id } });
      await this.audit.log(
        { action: 'billing_account.created', entityType: 'BillingAccount', entityId: a.id, summary: `Created billing account "${a.name}" (${a.payerType})`, after: input },
        tx,
      );
      return tx.billingAccount.findUniqueOrThrow({ where: { id: a.id }, include: RELATIONS });
    });
  }

  /** Deactivating stops new sales to the account; existing subscriptions stay billed to it. */
  async update(id: string, input: UpdateInput) {
    const a = await this.load(id);
    const renaming = input.name && input.name.toLowerCase() !== a.name.toLowerCase();
    const reactivating = input.isActive === true && !a.isActive;
    if (renaming || reactivating) await this.assertUniqueName(input.name ?? a.name, id);
    const { before, after, changed } = diff(a as BillingAccount, input);
    if (!changed.length) return this.prisma.db.billingAccount.findUniqueOrThrow({ where: { id }, include: RELATIONS });
    return this.prisma.db.$transaction(async (tx) => {
      const u = await tx.billingAccount.update({ where: { id }, data: input, include: RELATIONS });
      const action = changed.includes('isActive') ? (u.isActive ? 'billing_account.reactivated' : 'billing_account.deactivated') : 'billing_account.updated';
      await this.audit.log(
        { action, entityType: 'BillingAccount', entityId: id, summary: `Updated billing account "${u.name}" (${changed.join(', ')})`, before, after },
        tx,
      );
      return u;
    });
  }
}
