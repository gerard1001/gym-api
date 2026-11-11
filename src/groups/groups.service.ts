import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { addGroupMembersSchema, groupListQuerySchema, groupSchema, updateGroupSchema } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday } from '../common/request-context';
import { SUBS_FOR_SUMMARY, summarize } from '../members/membership.util';
import { DiscountsService } from '../discounts/discounts.service';
import { discountLabel } from '../discounts/pricing';

type GroupInput = z.infer<typeof groupSchema>;
type GroupUpdate = z.infer<typeof updateGroupSchema>;

/**
 * Member groups (family, company, school, club). A member can belong to several groups.
 * Leaving keeps the row with `leftAt` set, so history is preserved; re-joining clears it.
 */
@Injectable()
export class GroupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly discounts: DiscountsService,
  ) {}

  async list(query: z.infer<typeof groupListQuerySchema>) {
    const where: Prisma.MemberGroupWhereInput = {
      ...(query.status === 'all' ? {} : { status: query.status }),
      ...(query.groupType ? { groupType: query.groupType } : {}),
      ...(query.q
        ? {
            OR: [
              { name: { contains: query.q, mode: 'insensitive' } },
              { contactName: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const groups = await this.prisma.db.memberGroup.findMany({
      where,
      include: { _count: { select: { members: { where: { leftAt: null } } } } },
      orderBy: [{ status: 'asc' }, { name: 'asc' }],
    });
    return groups.map(({ _count, ...g }) => ({ ...g, memberCount: _count.members }));
  }

  async get(id: string, includeFormer: boolean) {
    const group = await this.prisma.db.memberGroup.findUnique({
      where: { id },
      include: {
        members: {
          where: includeFormer ? {} : { leftAt: null },
          include: { member: { include: { subscriptions: SUBS_FOR_SUMMARY } } },
          orderBy: [{ leftAt: { sort: 'desc', nulls: 'first' } }, { joinedAt: 'asc' }],
        },
        billingAccounts: { select: { id: true, name: true, payerType: true, isActive: true } },
        defaultDiscount: true,
      },
    });
    if (!group) throw notFound('Group');
    const today = gymToday();
    const { expiringSoonDays } = currentTenant();
    const { members, billingAccounts, defaultDiscount, ...g } = group;
    return {
      ...g,
      defaultDiscount: defaultDiscount
        ? { id: defaultDiscount.id, name: defaultDiscount.name, label: discountLabel(defaultDiscount, currentTenant().currency), status: defaultDiscount.status }
        : null,
      billingAccount: billingAccounts.at(0) ?? null,
      memberCount: members.filter((m) => !m.leftAt).length,
      members: members.map(({ member: m, joinedAt, leftAt }) => ({
        id: m.id,
        memberNumber: m.memberNumber,
        fullName: m.fullName,
        phone: m.phone,
        archivedAt: m.archivedAt,
        joinedAt,
        leftAt,
        membership: summarize(m.subscriptions, today, expiringSoonDays),
      })),
    };
  }

  private async load(id: string) {
    const group = await this.prisma.db.memberGroup.findUnique({ where: { id } });
    if (!group) throw notFound('Group');
    return group;
  }

  /** Active groups must have distinct names (case-insensitive); archived names can be reused. */
  private async assertUniqueName(name: string, excludeId?: string) {
    const clash = await this.prisma.db.memberGroup.findFirst({
      where: { status: 'ACTIVE', name: { equals: name, mode: 'insensitive' }, ...(excludeId ? { id: { not: excludeId } } : {}) },
    });
    if (clash) {
      throw new AppError('DUPLICATE_GROUP', `A group named "${clash.name}" already exists`, HttpStatus.CONFLICT, {
        fieldErrors: { name: 'Name already used' },
      });
    }
  }

  async create(input: GroupInput) {
    await this.assertUniqueName(input.name);
    if (input.defaultDiscountId) await this.discounts.assertUsable(input.defaultDiscountId);
    return this.prisma.db.$transaction(async (tx) => {
      const g = await tx.memberGroup.create({ data: { ...input, tenantId: currentTenant().id, createdById: ctx().userId ?? null } });
      await this.audit.log({ action: 'group.created', entityType: 'MemberGroup', entityId: g.id, summary: `Created group "${g.name}"`, after: input }, tx);
      return { ...g, memberCount: 0 };
    });
  }

  async update(id: string, input: GroupUpdate) {
    const group = await this.load(id);
    const nameChanged = input.name && input.name.toLowerCase() !== group.name.toLowerCase();
    const reactivating = input.status === 'ACTIVE' && group.status === 'ARCHIVED';
    if (nameChanged || reactivating) await this.assertUniqueName(input.name ?? group.name, id);
    if (input.defaultDiscountId) await this.discounts.assertUsable(input.defaultDiscountId);
    const { before, after, changed } = diff(group, input);
    if (!changed.length) return group;
    return this.prisma.db.$transaction(async (tx) => {
      const g = await tx.memberGroup.update({ where: { id }, data: input });
      const action = changed.includes('status') ? (g.status === 'ARCHIVED' ? 'group.archived' : 'group.restored') : 'group.updated';
      await this.audit.log(
        { action, entityType: 'MemberGroup', entityId: id, summary: `Updated group "${g.name}" (${changed.join(', ')})`, before, after },
        tx,
      );
      return g;
    });
  }

  /**
   * Adds members in bulk. Returns what happened to each id so the caller can show it:
   * added (new), rejoined (had left before), alreadyMembers, skipped (unknown, merged or archived).
   */
  async addMembers(groupId: string, input: z.infer<typeof addGroupMembersSchema>) {
    const group = await this.load(groupId);
    if (group.status !== 'ACTIVE') throw new AppError('GROUP_ARCHIVED', 'Restore this group before adding members', HttpStatus.CONFLICT);

    const members = await this.prisma.db.member.findMany({
      where: { id: { in: input.memberIds } },
      select: { id: true, fullName: true, archivedAt: true, mergedIntoId: true },
    });
    const found = new Map(members.map((m) => [m.id, m]));
    const existing = await this.prisma.db.groupMember.findMany({ where: { groupId, memberId: { in: input.memberIds } } });
    const rows = new Map(existing.map((r) => [r.memberId, r]));

    const result = { added: [] as string[], rejoined: [] as string[], alreadyMembers: [] as string[], skipped: [] as { id: string; reason: string }[] };
    for (const id of input.memberIds) {
      const m = found.get(id);
      if (!m) result.skipped.push({ id, reason: 'NOT_FOUND' });
      else if (m.mergedIntoId) result.skipped.push({ id, reason: 'MERGED' });
      else if (m.archivedAt) result.skipped.push({ id, reason: 'ARCHIVED' });
      else if (!rows.has(id)) result.added.push(id);
      else if (rows.get(id)!.leftAt) result.rejoined.push(id);
      else result.alreadyMembers.push(id);
    }

    if (result.added.length || result.rejoined.length) {
      const tenantId = currentTenant().id;
      const now = new Date();
      await this.prisma.db.$transaction(async (tx) => {
        if (result.added.length) {
          await tx.groupMember.createMany({ data: result.added.map((memberId) => ({ tenantId, groupId, memberId, joinedAt: now })) });
        }
        if (result.rejoined.length) {
          await tx.groupMember.updateMany({ where: { groupId, memberId: { in: result.rejoined } }, data: { joinedAt: now, leftAt: null } });
        }
        const names = [...result.added, ...result.rejoined].map((id) => found.get(id)!.fullName);
        await this.audit.log(
          {
            action: 'group.members_added',
            entityType: 'MemberGroup',
            entityId: groupId,
            summary: `Added ${names.length} member${names.length === 1 ? '' : 's'} to "${group.name}"`,
            after: { added: result.added, rejoined: result.rejoined, names },
          },
          tx,
        );
      });
    }
    return result;
  }

  async removeMember(groupId: string, memberId: string) {
    const group = await this.load(groupId);
    const row = await this.prisma.db.groupMember.findFirst({
      where: { groupId, memberId, leftAt: null },
      include: { member: { select: { fullName: true } } },
    });
    if (!row) throw notFound('Group member');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.groupMember.update({ where: { id: row.id }, data: { leftAt: new Date() } });
      await this.audit.log(
        { action: 'group.member_removed', entityType: 'MemberGroup', entityId: groupId, summary: `Removed ${row.member.fullName} from "${group.name}"`, before: { memberId } },
        tx,
      );
    });
  }
}
