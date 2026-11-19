import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { hasPermission } from '../common/request-context';
import { MembersService } from '../members/members.service';

const PER_SECTION = 5;

/**
 * The top-bar search: members (fuzzy), payments (receipt number, transaction ID), invoices,
 * groups and payers. A section is null when the caller cannot open what it lists.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly members: MembersService,
  ) {}

  async search(q: string) {
    const text = q.trim();
    const contains = { contains: text, mode: 'insensitive' as const };
    const canMembers = hasPermission('members.view');
    const canMoney = hasPermission('payments.view');
    const db = this.prisma.db;

    const [members, payments, invoices, groups, payers] = await Promise.all([
      canMembers ? this.members.quickSearch(text) : null,
      canMoney
        ? db.payment.findMany({
            where: { OR: [{ receiptNumber: contains }, { reference: contains }] },
            orderBy: { paidAt: 'desc' },
            take: PER_SECTION,
            include: { member: { select: { id: true, fullName: true, memberNumber: true } }, billingAccount: { select: { id: true, name: true } } },
          })
        : null,
      canMoney
        ? db.invoice.findMany({
            where: { OR: [{ invoiceNumber: contains }, { member: { fullName: contains } }, { billingAccount: { name: contains } }] },
            orderBy: { createdAt: 'desc' },
            take: PER_SECTION,
            include: { member: { select: { fullName: true } }, billingAccount: { select: { name: true } } },
          })
        : null,
      canMembers
        ? db.memberGroup.findMany({
            where: { name: contains, status: 'ACTIVE' },
            orderBy: { name: 'asc' },
            take: PER_SECTION,
            select: { id: true, name: true, groupType: true },
          })
        : null,
      canMoney
        ? db.billingAccount.findMany({
            where: { OR: [{ name: contains }, { contactName: contains }] } as Prisma.BillingAccountWhereInput,
            orderBy: { name: 'asc' },
            take: PER_SECTION,
            select: { id: true, name: true, payerType: true },
          })
        : null,
    ]);
    return {
      q: text,
      members: members ? members.slice(0, 6) : null,
      payments:
        payments?.map((p) => ({
          id: p.id,
          receiptNumber: p.receiptNumber,
          reference: p.reference,
          amount: p.amount,
          method: p.method,
          status: p.status,
          paidAt: p.paidAt,
          payer: p.member
            ? { kind: 'MEMBER' as const, id: p.member.id, name: p.member.fullName }
            : p.billingAccount
              ? { kind: 'ACCOUNT' as const, id: p.billingAccount.id, name: p.billingAccount.name }
              : null,
        })) ?? null,
      invoices:
        invoices?.map((i) => ({
          id: i.id,
          invoiceNumber: i.invoiceNumber,
          status: i.status,
          total: i.total,
          payerName: i.member?.fullName ?? i.billingAccount?.name ?? null,
        })) ?? null,
      groups: groups ?? null,
      payers: payers ?? null,
    };
  }
}
