import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type Member } from '@prisma/client';
import type { z } from 'zod';
import {
  formatPhone,
  MEMBERSHIP_STATUS_LABELS,
  normalizePhone,
  type createMemberSchema,
  type MemberListQuery,
  type updateMemberSchema,
} from '../shared';
import { toCsv } from '../common/csv';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday, hasPermission } from '../common/request-context';
import { BranchesService } from '../branches/branches.service';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { StorageService } from '../files/storage.service';
import { PaymentsService } from '../payments/payments.service';
import { paymentMoney, WITH_MONEY } from '../payments/ledger.service';
import { ACTIVE_FREEZES, memberBalances, membersOwing, membershipStatusWhere, presentSubscription, SUBS_FOR_SUMMARY, summarize } from './membership.util';
import { SaasService } from '../saas/saas.service';

type CreateInput = z.infer<typeof createMemberSchema>;
type UpdateInput = z.infer<typeof updateMemberSchema>;

const NIL_UUID = '00000000-0000-0000-0000-000000000000';

@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly branches: BranchesService,
    private readonly payments: PaymentsService,
    private readonly saas: SaasService,
  ) {}

  // ---------- Queries ----------

  private searchWhere(q?: string): Prisma.MemberWhereInput {
    if (!q) return {};
    const or: Prisma.MemberWhereInput[] = [
      { fullName: { contains: q, mode: 'insensitive' } },
      { memberNumber: { contains: q, mode: 'insensitive' } },
      { email: { contains: q, mode: 'insensitive' } },
    ];
    const digits = q.replace(/\D/g, '');
    if (digits.length >= 3) {
      // "0788 123" and "+250788123" should both match "+250788123456".
      or.push({ phone: { contains: digits.replace(/^0+/, '') } });
      const normalized = normalizePhone(q);
      if (normalized) or.push({ phone: normalized });
      // Member numbers are "M00042": allow searching "42".
      if (/^\d+$/.test(q.trim())) or.push({ memberNumber: { endsWith: q.trim().padStart(5, '0') } });
    }
    return { OR: or };
  }

  async list(query: MemberListQuery) {
    const tenant = currentTenant();
    const today = gymToday();
    const where = await this.buildWhere(query, today);
    const [rows, total] = await Promise.all([
      this.prisma.db.member.findMany({
        where,
        include: { subscriptions: SUBS_FOR_SUMMARY, branch: { select: { id: true, name: true } } },
        orderBy: query.q ? [{ fullName: 'asc' }] : [{ createdAt: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.db.member.count({ where }),
    ]);
    const [balances, waiting] = await Promise.all([memberBalances(this.prisma.db, tenant.id, rows.map((r) => r.id)), this.paymentsWaiting(rows.map((r) => r.id))]);
    return {
      items: rows.map((m) => this.presentListItem(m, today, tenant.expiringSoonDays, balances.get(m.id) ?? 0, waiting)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  private async buildWhere(query: MemberListQuery, today: string): Promise<Prisma.MemberWhereInput> {
    const tenant = currentTenant();
    const and: Prisma.MemberWhereInput[] = [
      query.filter === 'archived' ? { archivedAt: { not: null } } : { archivedAt: null },
      this.searchWhere(query.q),
    ];
    if (query.filter === 'unpaid') {
      const owing = await membersOwing(this.prisma.db, tenant.id);
      and.push({ id: { in: [...owing.keys()] } });
    } else if (query.filter !== 'archived' && query.filter !== 'all') {
      and.push(membershipStatusWhere(query.filter, today, tenant.expiringSoonDays));
    }
    if (query.planId) {
      and.push({
        subscriptions: { some: { planId: query.planId, status: { not: 'CANCELLED' }, endDate: { gte: toDbDate(today) } } },
      });
    }
    if (query.registeredFrom) and.push({ registrationDate: { gte: toDbDate(query.registeredFrom) } });
    if (query.registeredTo) and.push({ registrationDate: { lte: toDbDate(query.registeredTo) } });
    if (query.branchId) and.push({ branchId: query.branchId });
    if (query.groupId) and.push({ groups: { some: { groupId: query.groupId, leftAt: null } } });
    return { AND: and };
  }

  /**
   * "I paid" claims from the member page still waiting for staff, per member; null for staff
   * who cannot see payments.
   */
  private async paymentsWaiting(memberIds: string[]): Promise<Map<string, { count: number; amount: number }> | null> {
    if (!hasPermission('payments.view')) return null;
    if (!memberIds.length) return new Map();
    const rows = await this.prisma.db.paymentClaim.groupBy({ by: ['memberId'], where: { memberId: { in: memberIds }, status: 'PENDING' }, _count: { _all: true }, _sum: { amount: true } });
    return new Map(rows.map((r) => [r.memberId, { count: r._count._all, amount: r._sum.amount ?? 0 }]));
  }

  private presentListItem(
    m: Member & { subscriptions: Parameters<typeof summarize>[0]; branch?: { id: string; name: string } | null },
    today: string,
    expiringSoonDays: number,
    balance: number,
    waiting: Map<string, { count: number; amount: number }> | null,
  ) {
    return {
      id: m.id,
      memberNumber: m.memberNumber,
      fullName: m.fullName,
      phone: m.phone,
      email: m.email,
      photoUrl: m.photoPath ? `/api/files/${m.photoPath}` : null,
      registrationDate: fromDbDate(m.registrationDate),
      branch: m.branch ?? null,
      archivedAt: m.archivedAt,
      lastVisitAt: m.lastVisitAt,
      membership: summarize(m.subscriptions, today, expiringSoonDays),
      balance,
      /** Sent "I paid" from their page, not confirmed yet (null = no permission to see payments). */
      paymentWaiting: waiting ? (waiting.get(m.id) ?? null) : null,
    };
  }

  /** Quick search for the global search bar. */
  async quickSearch(q: string) {
    if (!q || q.trim().length < 2) return [];
    const tenant = currentTenant();
    const today = gymToday();
    const rows = await this.prisma.db.member.findMany({
      where: { AND: [{ archivedAt: null }, this.searchWhere(q.trim())] },
      include: { subscriptions: SUBS_FOR_SUMMARY },
      orderBy: { fullName: 'asc' },
      take: 8,
    });
    const waiting = await this.paymentsWaiting(rows.map((r) => r.id));
    return rows.map((m) => this.presentListItem(m, today, tenant.expiringSoonDays, 0, waiting));
  }

  async get(id: string) {
    const tenant = currentTenant();
    const today = gymToday();
    const m = await this.prisma.db.member.findUnique({
      where: { id },
      include: {
        subscriptions: { orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }], include: ACTIVE_FREEZES },
        payments: {
          orderBy: { paidAt: 'desc' },
          take: 100,
          include: { ...WITH_MONEY, allocations: { include: { refundAllocations: true, subscription: { select: { planName: true } } } } },
        },
        branch: { select: { id: true, name: true } },
        groups: {
          where: { leftAt: null },
          include: { group: { select: { id: true, name: true, groupType: true, status: true } } },
          orderBy: { joinedAt: 'asc' },
        },
      },
    });
    if (!m) throw notFound('Member');
    const [notesCount, waiting] = await Promise.all([this.prisma.db.memberNote.count({ where: { memberId: m.id, ...visibleNotesWhere() } }), this.paymentsWaiting([m.id])]);
    const money = await this.payments.payerFigures({ memberId: m.id });
    const staffIds = [...new Set(m.payments.map((p) => p.recordedById))];
    const staff = await this.prisma.system.user.findMany({ where: { id: { in: staffIds } }, select: { id: true, fullName: true } });
    const staffNames = new Map(staff.map((s) => [s.id, s.fullName]));
    const duplicates = await this.findDuplicates(m.phone, m.id);
    const mergedInto = m.mergedIntoId
      ? await this.prisma.db.member.findUnique({ where: { id: m.mergedIntoId }, select: { id: true, fullName: true, memberNumber: true } })
      : null;
    return {
      id: m.id,
      memberNumber: m.memberNumber,
      fullName: m.fullName,
      phone: m.phone,
      email: m.email,
      gender: m.gender,
      dateOfBirth: fromDbDate(m.dateOfBirth),
      address: m.address,
      emergencyContactName: m.emergencyContactName,
      emergencyContactPhone: m.emergencyContactPhone,
      photoUrl: m.photoPath ? `/api/files/${m.photoPath}` : null,
      registrationDate: fromDbDate(m.registrationDate),
      registrationSource: m.registrationSource,
      branch: m.branch,
      groups: m.groups.map((g) => ({ ...g.group, joinedAt: g.joinedAt })),
      notesCount,
      notes: m.notes,
      archivedAt: m.archivedAt,
      lastVisitAt: m.lastVisitAt,
      archivedReason: m.archivedReason,
      mergedInto,
      createdAt: m.createdAt,
      membership: summarize(m.subscriptions, today, tenant.expiringSoonDays),
      /** Positive = owes, negative = in credit (due − received). */
      balance: money.balance,
      /** Paid but not yet put towards a membership (e.g. after a cancellation). */
      credit: money.credit,
      /** "I paid" from the member page waiting for staff; details: GET /payment-claims?memberId=. */
      paymentWaiting: waiting ? (waiting.get(m.id) ?? null) : null,
      money,
      subscriptions: m.subscriptions.map((s) => presentSubscription(s, today)),
      payments: m.payments.map((p) => {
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
          reversalReason: p.reversalReason,
          allocations: p.allocations
            .filter((a) => money.allocNet(a) > 0)
            .map((a) => ({ subscriptionId: a.subscriptionId, planName: a.subscription.planName, amount: money.allocNet(a) })),
          unallocated: money.unallocated,
          refunded: money.refunded,
          pendingRefunds: money.pendingRefunds,
          refunds: p.refunds.map((r) => ({ id: r.id, refundNumber: r.refundNumber, amount: r.amount, status: r.status, refundedAt: r.refundedAt })),
          recordedBy: staffNames.get(p.recordedById) ?? null,
        };
      }),
      possibleDuplicates: duplicates,
    };
  }

  async findDuplicates(phone: string, excludeId?: string) {
    const normalized = normalizePhone(phone);
    if (!normalized) return [];
    const rows = await this.prisma.db.member.findMany({
      where: { phone: normalized, mergedIntoId: null, ...(excludeId ? { id: { not: excludeId } } : {}) },
      select: { id: true, memberNumber: true, fullName: true, phone: true, archivedAt: true },
      take: 5,
    });
    return rows;
  }

  // ---------- Mutations ----------

  async create(input: CreateInput) {
    await this.saas.assertCanAdd('members');
    const { confirmDuplicate, ...data } = input;
    const duplicates = await this.findDuplicates(data.phone);
    if (duplicates.length && !confirmDuplicate) {
      throw new AppError('POSSIBLE_DUPLICATE', 'A member with this phone number already exists', HttpStatus.CONFLICT, {
        duplicates,
      });
    }
    const tenant = currentTenant();
    const branchId = data.branchId !== undefined ? data.branchId : await this.defaultBranchId();
    if (branchId) await this.branches.assertBranch(branchId);
    return this.prisma.db.$transaction(async (tx) => {
      const { memberSeq } = await tx.tenant.update({
        where: { id: tenant.id },
        data: { memberSeq: { increment: 1 } },
        select: { memberSeq: true },
      });
      const member = await tx.member.create({
        data: {
          tenantId: tenant.id,
          memberNumber: `M${String(memberSeq).padStart(5, '0')}`,
          ...data,
          branchId,
          dateOfBirth: data.dateOfBirth ? toDbDate(data.dateOfBirth) : null,
          registrationDate: toDbDate(data.registrationDate ?? gymToday()),
          registrationSource: 'MANUAL',
          createdById: ctx().userId,
        },
      });
      await this.audit.log(
        {
          action: 'member.created',
          entityType: 'Member',
          entityId: member.id,
          summary: `Registered ${member.fullName} (${member.memberNumber})${duplicates.length ? ' despite duplicate phone warning' : ''}`,
        },
        tx,
      );
      return { id: member.id, memberNumber: member.memberNumber };
    });
  }

  async update(id: string, input: UpdateInput & { confirmDuplicate?: boolean }) {
    const member = await this.prisma.db.member.findUnique({ where: { id } });
    if (!member) throw notFound('Member');
    const { confirmDuplicate, ...rest } = input;
    const { dateOfBirth, registrationDate, ...plain } = rest;
    const data: Prisma.MemberUncheckedUpdateInput = { ...plain };
    if (dateOfBirth !== undefined) data.dateOfBirth = dateOfBirth ? toDbDate(dateOfBirth) : null;
    if (registrationDate) data.registrationDate = toDbDate(registrationDate);
    if (rest.branchId && rest.branchId !== member.branchId) await this.branches.assertBranch(rest.branchId);
    if (rest.phone && rest.phone !== member.phone) {
      const duplicates = await this.findDuplicates(rest.phone, id);
      if (duplicates.length && !confirmDuplicate) {
        throw new AppError('POSSIBLE_DUPLICATE', 'Another member already uses this phone number', HttpStatus.CONFLICT, { duplicates });
      }
    }
    const { before, after, changed } = diff(member, data as Partial<Member>);
    if (!changed.length) return { id };
    await this.prisma.db.$transaction(async (tx) => {
      await tx.member.update({ where: { id }, data });
      await this.audit.log(
        { action: 'member.updated', entityType: 'Member', entityId: id, summary: `Updated ${member.fullName} (${changed.join(', ')})`, before, after },
        tx,
      );
    });
    return { id };
  }

  async archive(id: string, reason: string | null) {
    const member = await this.prisma.db.member.findUnique({ where: { id } });
    if (!member) throw notFound('Member');
    if (member.archivedAt) throw new AppError('ALREADY_ARCHIVED', 'This member is already archived');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.member.update({ where: { id }, data: { archivedAt: new Date(), archivedReason: reason } });
      await this.audit.log({ action: 'member.archived', entityType: 'Member', entityId: id, summary: `Archived ${member.fullName}`, reason }, tx);
    });
    return { id };
  }

  async restore(id: string) {
    const member = await this.prisma.db.member.findUnique({ where: { id } });
    if (!member) throw notFound('Member');
    if (!member.archivedAt) throw new AppError('NOT_ARCHIVED', 'This member is not archived');
    await this.saas.assertCanAdd('members');
    if (member.mergedIntoId) throw new AppError('MERGED', 'This record was merged into another member and cannot be restored');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.member.update({ where: { id }, data: { archivedAt: null, archivedReason: null } });
      await this.audit.log({ action: 'member.restored', entityType: 'Member', entityId: id, summary: `Restored ${member.fullName}` }, tx);
    });
    return { id };
  }

  /**
   * Merge a duplicate into this member: history (subscriptions, payments) moves to the kept
   * member, empty profile fields are filled from the duplicate, and the duplicate is archived
   * with a pointer to the kept record. Nothing is deleted.
   */
  async merge(keepId: string, duplicateId: string, reason: string) {
    if (keepId === duplicateId) throw new AppError('SAME_MEMBER', 'Choose two different members');
    const [keep, dup] = await Promise.all([
      this.prisma.db.member.findUnique({ where: { id: keepId } }),
      this.prisma.db.member.findUnique({ where: { id: duplicateId } }),
    ]);
    if (!keep || !dup) throw notFound('Member');
    if (keep.mergedIntoId || dup.mergedIntoId) throw new AppError('MERGED', 'One of these members was already merged');

    const fillable = ['email', 'gender', 'dateOfBirth', 'address', 'emergencyContactName', 'emergencyContactPhone', 'photoPath', 'notes'] as const;
    const fill: Record<string, unknown> = {};
    for (const f of fillable) if (keep[f] == null && dup[f] != null) fill[f] = dup[f];
    if (!keep.branchId && dup.branchId) fill.branchId = dup.branchId;
    if (dup.registrationDate < keep.registrationDate) fill.registrationDate = dup.registrationDate;

    await this.prisma.db.$transaction(async (tx) => {
      const subs = await tx.subscription.updateMany({ where: { memberId: dup.id }, data: { memberId: keep.id } });
      const pays = await tx.payment.updateMany({ where: { memberId: dup.id }, data: { memberId: keep.id } });
      const notes = await tx.memberNote.updateMany({ where: { memberId: dup.id }, data: { memberId: keep.id } });
      await tx.billingAccount.updateMany({ where: { memberId: dup.id }, data: { memberId: keep.id } });
      // Visits move with them; the duplicate's QR code stops working (the kept member's stays).
      await tx.attendanceRecord.updateMany({ where: { memberId: dup.id }, data: { memberId: keep.id } });
      await tx.memberQrCode.updateMany({ where: { memberId: dup.id, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.memberQrCode.updateMany({ where: { memberId: dup.id }, data: { memberId: keep.id } });
      if (dup.lastVisitAt && (!keep.lastVisitAt || dup.lastVisitAt > keep.lastVisitAt)) {
        await tx.member.update({ where: { id: keep.id }, data: { lastVisitAt: dup.lastVisitAt } });
      }
      const groups = await this.mergeGroupMemberships(tx, dup.id, keep.id);
      await this.mergeUserLinks(tx, dup.id, keep.id);
      if (Object.keys(fill).length) await tx.member.update({ where: { id: keep.id }, data: fill });
      await tx.member.update({
        where: { id: dup.id },
        data: { mergedIntoId: keep.id, archivedAt: dup.archivedAt ?? new Date(), archivedReason: `Merged into ${keep.memberNumber}` },
      });
      await this.audit.log(
        {
          action: 'member.merged',
          entityType: 'Member',
          entityId: keep.id,
          summary: `Merged ${dup.fullName} (${dup.memberNumber}) into ${keep.fullName} (${keep.memberNumber}) — ${subs.count} memberships, ${pays.count} payments, ${notes.count} notes, ${groups} group memberships moved`,
          before: { duplicateId: dup.id },
          after: { filledFields: Object.keys(fill) },
          reason,
        },
        tx,
      );
    });
    return { id: keep.id };
  }

  /** Group rows of the duplicate move to the kept member; where both were in a group, keep one row. */
  private async mergeGroupMemberships(tx: ScopedTx, dupId: string, keepId: string): Promise<number> {
    const [dupRows, keepRows] = await Promise.all([
      tx.groupMember.findMany({ where: { memberId: dupId } }),
      tx.groupMember.findMany({ where: { memberId: keepId } }),
    ]);
    const keepByGroup = new Map(keepRows.map((r) => [r.groupId, r]));
    for (const d of dupRows) {
      const k = keepByGroup.get(d.groupId);
      if (!k) {
        await tx.groupMember.update({ where: { id: d.id }, data: { memberId: keepId } });
        continue;
      }
      // Same group on both records: earliest join, and still a member if either one still was.
      const leftAt = !k.leftAt || !d.leftAt ? null : k.leftAt > d.leftAt ? k.leftAt : d.leftAt;
      const joinedAt = d.joinedAt < k.joinedAt ? d.joinedAt : k.joinedAt;
      await tx.groupMember.update({ where: { id: k.id }, data: { joinedAt, leftAt } });
      await tx.groupMember.delete({ where: { id: d.id } });
    }
    return dupRows.length;
  }

  private async mergeUserLinks(tx: ScopedTx, dupId: string, keepId: string) {
    const [dupLinks, keepLinks] = await Promise.all([
      tx.memberUserLink.findMany({ where: { memberId: dupId } }),
      tx.memberUserLink.findMany({ where: { memberId: keepId }, select: { userId: true } }),
    ]);
    const linked = new Set(keepLinks.map((l) => l.userId));
    for (const l of dupLinks) {
      if (linked.has(l.userId)) await tx.memberUserLink.delete({ where: { id: l.id } });
      else await tx.memberUserLink.update({ where: { id: l.id }, data: { memberId: keepId } });
    }
  }

  /** Creator's home branch if active, else the gym's only active branch, else none. */
  private async defaultBranchId(): Promise<string | null> {
    const staffId = ctx().staffMembershipId;
    if (staffId) {
      const staff = await this.prisma.db.staffMembership.findUnique({ where: { id: staffId }, include: { branch: true } });
      if (staff?.branch?.status === 'ACTIVE') return staff.branch.id;
    }
    const active = await this.prisma.db.branch.findMany({ where: { status: 'ACTIVE' }, select: { id: true }, take: 2 });
    return active.length === 1 ? active[0].id : null;
  }

  async setPhoto(id: string, file: Express.Multer.File) {
    const member = await this.prisma.db.member.findUnique({ where: { id } });
    if (!member) throw notFound('Member');
    const path = await this.storage.saveImage(currentTenant().id, file);
    await this.prisma.db.member.update({ where: { id }, data: { photoPath: path } });
    await this.storage.remove(member.photoPath);
    await this.audit.log({ action: 'member.photo_changed', entityType: 'Member', entityId: id, summary: `Updated photo of ${member.fullName}` });
    return { photoUrl: `/api/files/${path}` };
  }

  // ---------- Export ----------

  async exportCsv(query: MemberListQuery): Promise<string> {
    const tenant = currentTenant();
    const today = gymToday();
    const where = await this.buildWhere(query, today);
    const rows = await this.prisma.db.member.findMany({
      where,
      include: { subscriptions: SUBS_FOR_SUMMARY, branch: { select: { name: true } } },
      orderBy: { memberNumber: 'asc' },
      take: 20_000,
    });
    const balances = await memberBalances(this.prisma.db, tenant.id);
    const header = [
      'Member ID', 'Full name', 'Phone', 'Email', 'Gender', 'Date of birth', 'Address',
      'Emergency contact', 'Emergency phone', 'Registration date', 'Membership status',
      'Current plan', 'Valid until', `Balance (${tenant.currency})`, 'Branch', 'Archived',
    ];
    const lines = rows.map((m) => {
      const s = summarize(m.subscriptions, today, tenant.expiringSoonDays);
      return [
        m.memberNumber, m.fullName, formatPhone(m.phone), m.email, m.gender, fromDbDate(m.dateOfBirth), m.address,
        m.emergencyContactName, formatPhone(m.emergencyContactPhone), fromDbDate(m.registrationDate),
        MEMBERSHIP_STATUS_LABELS[s.status], s.currentPlan, s.validUntil, balances.get(m.id) ?? 0, m.branch?.name ?? '', m.archivedAt ? 'Yes' : 'No',
      ];
    });
    await this.audit.log({
      action: 'member.exported',
      entityType: 'Member',
      summary: `Exported ${rows.length} members (filter: ${query.filter}${query.q ? `, search "${query.q}"` : ''})`,
    });
    return toCsv([header, ...lines]);
  }
}

/** Notes the current staff member may see: shared ones, their own, or all with members.notes_manage. */
export function visibleNotesWhere(): Prisma.MemberNoteWhereInput {
  if (hasPermission('members.notes_manage')) return {};
  return { OR: [{ isPrivate: false }, { authorUserId: ctx().userId ?? NIL_UUID }] };
}
