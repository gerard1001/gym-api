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
import { PrismaService } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { StorageService } from '../files/storage.service';
import { memberBalances, membersOwing, membershipStatusWhere, presentSubscription, summarize } from './membership.util';

type CreateInput = z.infer<typeof createMemberSchema>;
type UpdateInput = z.infer<typeof updateMemberSchema>;

const SUBS_FOR_SUMMARY = { orderBy: { endDate: 'desc' as const }, take: 12 };

@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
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
        include: { subscriptions: SUBS_FOR_SUMMARY },
        orderBy: query.q ? [{ fullName: 'asc' }] : [{ createdAt: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.db.member.count({ where }),
    ]);
    const balances = await memberBalances(this.prisma.db, tenant.id, rows.map((r) => r.id));
    return {
      items: rows.map((m) => this.presentListItem(m, today, tenant.expiringSoonDays, balances.get(m.id) ?? 0)),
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
    return { AND: and };
  }

  private presentListItem(
    m: Member & { subscriptions: Parameters<typeof summarize>[0] },
    today: string,
    expiringSoonDays: number,
    balance: number,
  ) {
    return {
      id: m.id,
      memberNumber: m.memberNumber,
      fullName: m.fullName,
      phone: m.phone,
      email: m.email,
      photoUrl: m.photoPath ? `/api/files/${m.photoPath}` : null,
      registrationDate: fromDbDate(m.registrationDate),
      archivedAt: m.archivedAt,
      membership: summarize(m.subscriptions, today, expiringSoonDays),
      balance,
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
    return rows.map((m) => this.presentListItem(m, today, tenant.expiringSoonDays, 0));
  }

  async get(id: string) {
    const tenant = currentTenant();
    const today = gymToday();
    const m = await this.prisma.db.member.findUnique({
      where: { id },
      include: {
        subscriptions: { orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }] },
        payments: { orderBy: { paidAt: 'desc' }, take: 100 },
      },
    });
    if (!m) throw notFound('Member');
    const balance = (await memberBalances(this.prisma.db, tenant.id, [m.id])).get(m.id) ?? 0;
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
      notes: m.notes,
      archivedAt: m.archivedAt,
      archivedReason: m.archivedReason,
      mergedInto,
      createdAt: m.createdAt,
      membership: summarize(m.subscriptions, today, tenant.expiringSoonDays),
      balance,
      subscriptions: m.subscriptions.map((s) => presentSubscription(s, today)),
      payments: m.payments.map((p) => ({
        id: p.id,
        receiptNumber: p.receiptNumber,
        type: p.type,
        amount: p.amount,
        currency: p.currency,
        method: p.method,
        methodOther: p.methodOther,
        reference: p.reference,
        paidAt: p.paidAt,
        notes: p.notes,
        status: p.status,
        reversalReason: p.reversalReason,
        subscriptionId: p.subscriptionId,
        refundOfId: p.refundOfId,
        recordedBy: staffNames.get(p.recordedById) ?? null,
      })),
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
    const { confirmDuplicate, ...data } = input;
    const duplicates = await this.findDuplicates(data.phone);
    if (duplicates.length && !confirmDuplicate) {
      throw new AppError('POSSIBLE_DUPLICATE', 'A member with this phone number already exists', HttpStatus.CONFLICT, {
        duplicates,
      });
    }
    const tenant = currentTenant();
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
    if (dup.registrationDate < keep.registrationDate) fill.registrationDate = dup.registrationDate;

    await this.prisma.db.$transaction(async (tx) => {
      const subs = await tx.subscription.updateMany({ where: { memberId: dup.id }, data: { memberId: keep.id } });
      const pays = await tx.payment.updateMany({ where: { memberId: dup.id }, data: { memberId: keep.id } });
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
          summary: `Merged ${dup.fullName} (${dup.memberNumber}) into ${keep.fullName} (${keep.memberNumber}) — ${subs.count} memberships, ${pays.count} payments moved`,
          before: { duplicateId: dup.id },
          after: { filledFields: Object.keys(fill) },
          reason,
        },
        tx,
      );
    });
    return { id: keep.id };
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
      include: { subscriptions: SUBS_FOR_SUMMARY },
      orderBy: { memberNumber: 'asc' },
      take: 20_000,
    });
    const balances = await memberBalances(this.prisma.db, tenant.id);
    const header = [
      'Member ID', 'Full name', 'Phone', 'Email', 'Gender', 'Date of birth', 'Address',
      'Emergency contact', 'Emergency phone', 'Registration date', 'Membership status',
      'Current plan', 'Valid until', `Balance (${tenant.currency})`, 'Archived',
    ];
    const lines = rows.map((m) => {
      const s = summarize(m.subscriptions, today, tenant.expiringSoonDays);
      return [
        m.memberNumber, m.fullName, formatPhone(m.phone), m.email, m.gender, fromDbDate(m.dateOfBirth), m.address,
        m.emergencyContactName, formatPhone(m.emergencyContactPhone), fromDbDate(m.registrationDate),
        MEMBERSHIP_STATUS_LABELS[s.status], s.currentPlan, s.validUntil, balances.get(m.id) ?? 0, m.archivedAt ? 'Yes' : 'No',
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

function toCsv(rows: unknown[][]): string {
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return '';
    let s = String(v);
    // Prevent formula injection when opened in Excel.
    if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // BOM so Excel opens UTF-8 correctly.
  return '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n');
}
