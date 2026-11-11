import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { discountIssues, type DiscountState, type discountListQuerySchema, type discountSchema, type updateDiscountSchema } from '../shared';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { discountLabel, type AppliedLine, type Candidate, type DiscountWithTargets } from './pricing';

type CreateInput = z.infer<typeof discountSchema>;
type UpdateInput = z.infer<typeof updateDiscountSchema>;

export const DISCOUNT_TARGETS = {
  plans: { include: { plan: { select: { id: true, name: true } } } },
  priceOptions: { include: { priceOption: { select: { id: true, label: true, planId: true } } } },
} as const;

type DiscountFull = Prisma.DiscountGetPayload<{ include: typeof DISCOUNT_TARGETS }>;

/** PERCENT is stored in basis points; the API speaks percentages. */
const toStored = (valueType: string, value: number) => (valueType === 'PERCENT' ? Math.round(value * 100) : value);
const toApi = (valueType: string, stored: number) => (valueType === 'PERCENT' ? stored / 100 : stored);

/**
 * Discounts: reusable price rules (20% off, 5,000 off, "pay 30,000").
 * They reach a sale three ways: picked by staff, as a group's default, or through a promotion.
 * Applied amounts are snapshotted on the subscription (subscription_discounts) and never
 * recalculated; usage counts are kept in the same transaction as the sale and released on cancel.
 */
@Injectable()
export class DiscountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ---------- Presenting ----------

  state(d: Pick<DiscountWithTargets, 'status' | 'validFrom' | 'validUntil' | 'usageLimit' | 'usageCount'>, today = gymToday()): DiscountState {
    if (d.status !== 'ACTIVE') return d.status;
    const from = fromDbDate(d.validFrom);
    const until = fromDbDate(d.validUntil);
    if (from && from > today) return 'SCHEDULED';
    if (until && until < today) return 'EXPIRED';
    if (d.usageLimit != null && d.usageCount >= d.usageLimit) return 'USED_UP';
    return 'ACTIVE';
  }

  present(d: DiscountFull) {
    const currency = currentTenant().currency;
    return {
      id: d.id,
      name: d.name,
      description: d.description,
      scope: d.scope,
      valueType: d.valueType,
      /** PERCENT: percentage (20 = 20%); FIXED: amount off; PRICE: price to pay. */
      value: toApi(d.valueType, d.value),
      label: discountLabel(d, currency),
      maxDiscountAmount: d.maxDiscountAmount,
      minimumDurationValue: d.minimumDurationValue,
      minimumDurationUnit: d.minimumDurationUnit,
      minimumGroupSize: d.minimumGroupSize,
      usageLimit: d.usageLimit,
      usageCount: d.usageCount,
      usesLeft: d.usageLimit == null ? null : Math.max(0, d.usageLimit - d.usageCount),
      validFrom: fromDbDate(d.validFrom),
      validUntil: fromDbDate(d.validUntil),
      combinable: d.combinable,
      status: d.status,
      /** ACTIVE / SCHEDULED / EXPIRED / USED_UP / INACTIVE / ARCHIVED. */
      state: this.state(d),
      plans: d.plans.map((p) => p.plan),
      priceOptions: d.priceOptions.map((o) => o.priceOption),
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
    };
  }

  // ---------- CRUD ----------

  async list(query: z.infer<typeof discountListQuerySchema>) {
    const rows = await this.prisma.db.discount.findMany({
      where: {
        ...(query.status === 'all' ? {} : { status: query.status }),
        ...(query.scope ? { scope: query.scope } : {}),
        ...(query.q ? { name: { contains: query.q, mode: 'insensitive' } } : {}),
      },
      include: DISCOUNT_TARGETS,
      orderBy: [{ status: 'asc' }, { name: 'asc' }],
    });
    const items = rows.map((d) => this.present(d));
    return items.filter(
      (d) =>
        (!query.forSale || d.state === 'ACTIVE') &&
        (!query.planId ||
          (d.scope === 'PLAN' ? d.plans.some((p) => p.id === query.planId) : d.scope === 'PRICE_OPTION' ? d.priceOptions.some((o) => o.planId === query.planId) : true)),
    );
  }

  async get(id: string) {
    const d = await this.prisma.db.discount.findUnique({ where: { id }, include: DISCOUNT_TARGETS });
    if (!d) throw notFound('Discount');
    const [usage, groups, promotions] = await Promise.all([
      this.prisma.db.subscriptionDiscount.aggregate({
        where: { discountId: id, subscription: { status: { not: 'CANCELLED' } } },
        _sum: { discountAmount: true },
        _count: { _all: true },
      }),
      this.prisma.db.memberGroup.findMany({ where: { defaultDiscountId: id }, select: { id: true, name: true, status: true } }),
      this.prisma.db.promotion.findMany({ where: { discountId: id }, select: { id: true, name: true, code: true, status: true } }),
    ]);
    return {
      ...this.present(d),
      stats: { subscriptions: usage._count._all, totalDiscounted: usage._sum.discountAmount ?? 0 },
      defaultForGroups: groups,
      promotions,
    };
  }

  /** Plans and options must belong to this gym; options must sit under the chosen plans (if any). */
  private async assertTargets(planIds: string[], priceOptionIds: string[]) {
    if (planIds.length) {
      const found = await this.prisma.db.membershipPlan.count({ where: { id: { in: planIds } } });
      if (found !== planIds.length) throw new AppError('PLAN_NOT_FOUND', 'One of the plans was not found', HttpStatus.BAD_REQUEST, { fieldErrors: { planIds: 'Unknown plan' } });
    }
    if (priceOptionIds.length) {
      const options = await this.prisma.db.planPriceOption.findMany({ where: { id: { in: priceOptionIds } }, select: { planId: true } });
      if (options.length !== priceOptionIds.length) {
        throw new AppError('OPTION_NOT_FOUND', 'One of the price options was not found', HttpStatus.BAD_REQUEST, { fieldErrors: { priceOptionIds: 'Unknown option' } });
      }
      if (planIds.length && options.some((o) => !planIds.includes(o.planId))) {
        throw new AppError('OPTION_OUTSIDE_PLANS', 'A chosen price option belongs to a plan that is not selected', HttpStatus.BAD_REQUEST, {
          fieldErrors: { priceOptionIds: 'Not part of the chosen plans' },
        });
      }
    }
  }

  private async assertUniqueName(name: string, excludeId?: string) {
    const clash = await this.prisma.db.discount.findFirst({
      where: { status: { not: 'ARCHIVED' }, name: { equals: name, mode: 'insensitive' }, ...(excludeId ? { id: { not: excludeId } } : {}) },
    });
    if (clash) throw new AppError('DUPLICATE_DISCOUNT', `A discount named "${clash.name}" already exists`, HttpStatus.CONFLICT, { fieldErrors: { name: 'Name already used' } });
  }

  private async writeTargets(tx: ScopedTx, discountId: string, planIds: string[], priceOptionIds: string[]) {
    const tenantId = currentTenant().id;
    await tx.discountPlan.deleteMany({ where: { discountId } });
    await tx.planPriceDiscount.deleteMany({ where: { discountId } });
    if (planIds.length) await tx.discountPlan.createMany({ data: planIds.map((planId) => ({ tenantId, discountId, planId })) });
    if (priceOptionIds.length) {
      await tx.planPriceDiscount.createMany({ data: priceOptionIds.map((priceOptionId, priority) => ({ tenantId, discountId, priceOptionId, priority })) });
    }
  }

  private scalarData(input: Omit<CreateInput, 'planIds' | 'priceOptionIds'>) {
    return {
      name: input.name,
      description: input.description,
      scope: input.scope,
      valueType: input.valueType,
      value: toStored(input.valueType, input.value),
      maxDiscountAmount: input.maxDiscountAmount ?? null,
      minimumDurationValue: input.minimumDurationValue ?? null,
      minimumDurationUnit: input.minimumDurationUnit ?? null,
      minimumGroupSize: input.minimumGroupSize ?? null,
      usageLimit: input.usageLimit ?? null,
      validFrom: input.validFrom ? toDbDate(input.validFrom) : null,
      validUntil: input.validUntil ? toDbDate(input.validUntil) : null,
      combinable: input.combinable,
    };
  }

  async create(input: CreateInput) {
    await this.assertUniqueName(input.name);
    await this.assertTargets(input.planIds, input.priceOptionIds);
    return this.prisma.db.$transaction(async (tx) => {
      const d = await tx.discount.create({ data: { ...this.scalarData(input), tenantId: currentTenant().id, createdById: ctx().userId ?? null } });
      await this.writeTargets(tx, d.id, input.planIds, input.priceOptionIds);
      await this.audit.log({ action: 'discount.created', entityType: 'Discount', entityId: d.id, summary: `Created discount "${d.name}" (${discountLabel(d, currentTenant().currency)})`, after: input }, tx);
      return this.present(await tx.discount.findUniqueOrThrow({ where: { id: d.id }, include: DISCOUNT_TARGETS }));
    });
  }

  /** Changes apply to future sales only; memberships already sold keep their snapshot. */
  async update(id: string, input: UpdateInput) {
    const existing = await this.prisma.db.discount.findUnique({ where: { id }, include: DISCOUNT_TARGETS });
    if (!existing) throw notFound('Discount');
    const current = this.present(existing);
    const merged = {
      ...current,
      ...input,
      planIds: input.planIds ?? current.plans.map((p) => p.id),
      priceOptionIds: input.priceOptionIds ?? current.priceOptions.map((o) => o.id),
    };
    const issues = discountIssues(merged);
    if (Object.keys(issues).length) throw new AppError('VALIDATION_FAILED', Object.values(issues)[0], HttpStatus.BAD_REQUEST, { fieldErrors: issues });
    if (input.name && input.name.toLowerCase() !== existing.name.toLowerCase()) await this.assertUniqueName(input.name, id);
    if (input.status && input.status !== 'ARCHIVED' && existing.status === 'ARCHIVED') await this.assertUniqueName(merged.name, id);
    const targetsChanged = !!input.planIds || !!input.priceOptionIds;
    if (targetsChanged) await this.assertTargets(merged.planIds, merged.priceOptionIds);

    const { before, after, changed } = diff(
      { ...current, planIds: current.plans.map((p) => p.id), priceOptionIds: current.priceOptions.map((o) => o.id) },
      input,
    );
    if (!changed.length) return current;
    return this.prisma.db.$transaction(async (tx) => {
      await tx.discount.update({ where: { id }, data: { ...this.scalarData(merged), status: merged.status } });
      if (targetsChanged) await this.writeTargets(tx, id, merged.planIds, merged.priceOptionIds);
      const action = changed.includes('status') ? `discount.${merged.status.toLowerCase()}` : 'discount.updated';
      await this.audit.log({ action, entityType: 'Discount', entityId: id, summary: `Updated discount "${merged.name}" (${changed.join(', ')})`, before, after }, tx);
      return this.present(await tx.discount.findUniqueOrThrow({ where: { id }, include: DISCOUNT_TARGETS }));
    });
  }

  /** For a group's default discount: must exist and not be archived. */
  async assertUsable(id: string) {
    const d = await this.prisma.db.discount.findUnique({ where: { id } });
    if (!d) throw new AppError('DISCOUNT_NOT_FOUND', 'Discount not found', HttpStatus.BAD_REQUEST, { fieldErrors: { defaultDiscountId: 'Unknown discount' } });
    if (d.status === 'ARCHIVED') throw new AppError('DISCOUNT_ARCHIVED', `"${d.name}" is archived`, HttpStatus.BAD_REQUEST, { fieldErrors: { defaultDiscountId: 'Archived' } });
    return d;
  }

  // ---------- Sale-time support ----------

  /**
   * Everything that could discount a sale, in stacking order: the group's default, a promotion
   * code, discounts staff picked, then code-free promotions. Eligibility is decided later per member.
   */
  async loadCandidates(input: { discountIds: string[]; promotionCode?: string; groupDefaultDiscountId?: string | null; automatic: boolean }) {
    const out: Candidate[] = [];
    const include = { plans: true, priceOptions: true } as const;
    if (input.automatic && input.groupDefaultDiscountId) {
      const d = await this.prisma.db.discount.findUnique({ where: { id: input.groupDefaultDiscountId }, include });
      if (d) out.push({ source: 'GROUP', discount: d, explicit: false });
    }
    if (input.promotionCode) {
      const p = await this.prisma.db.promotion.findFirst({ where: { code: input.promotionCode.toUpperCase() }, include: { discount: { include } } });
      if (!p) {
        throw new AppError('PROMOTION_CODE_INVALID', `"${input.promotionCode}" is not a valid code`, HttpStatus.BAD_REQUEST, { fieldErrors: { promotionCode: 'Unknown code' } });
      }
      const { discount, ...promotion } = p;
      out.push({ source: 'PROMOTION', discount, promotion, explicit: true });
    }
    if (input.discountIds.length) {
      const rows = await this.prisma.db.discount.findMany({ where: { id: { in: input.discountIds } }, include });
      if (rows.length !== input.discountIds.length) {
        throw new AppError('DISCOUNT_NOT_FOUND', 'One of the chosen discounts was not found', HttpStatus.BAD_REQUEST, { fieldErrors: { discountIds: 'Unknown discount' } });
      }
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const id of input.discountIds) out.push({ source: 'MANUAL', discount: byId.get(id)!, explicit: true });
    }
    if (input.automatic) {
      const promos = await this.prisma.db.promotion.findMany({
        where: { status: 'ACTIVE', code: null },
        include: { discount: { include } },
        orderBy: { createdAt: 'asc' },
      });
      for (const { discount, ...promotion } of promos) out.push({ source: 'PROMOTION', discount, promotion, explicit: false });
    }
    return out;
  }

  async groupSize(groupId: string | null) {
    return groupId ? this.prisma.db.groupMember.count({ where: { groupId, leftAt: null } }) : 0;
  }

  /** memberId → (promotionId → redemptions on non-cancelled memberships). */
  async memberRedemptions(memberIds: string[], candidates: Candidate[]) {
    const promotionIds = [...new Set(candidates.flatMap((c) => (c.promotion?.perMemberLimit ? [c.promotion.id] : [])))];
    const out = new Map<string, Map<string, number>>();
    if (!promotionIds.length || !memberIds.length) return out;
    const rows = await this.prisma.db.promotionRedemption.groupBy({
      by: ['memberId', 'promotionId'],
      where: { memberId: { in: memberIds }, promotionId: { in: promotionIds }, subscription: { status: { not: 'CANCELLED' } } },
      _count: { _all: true },
    });
    for (const r of rows) {
      if (!out.has(r.memberId)) out.set(r.memberId, new Map());
      out.get(r.memberId)!.set(r.promotionId, r._count._all);
    }
    return out;
  }

  /**
   * Saves discount lines for a new subscription and counts usage. Usage limits are re-checked
   * atomically here (a conditional UPDATE locks the row), so two sales can't both take the last use.
   */
  async recordApplied(
    tx: ScopedTx,
    sub: { id: string; memberId: string },
    lines: AppliedLine[],
    extra: { saleSaving: number; saleLabel: string; reason: string | null },
  ) {
    const tenantId = currentTenant().id;
    const approvedById = ctx().userId ?? null;
    if (extra.saleSaving > 0) {
      await tx.subscriptionDiscount.create({
        data: { tenantId, subscriptionId: sub.id, label: extra.saleLabel, valueType: 'FIXED', appliedValue: extra.saleSaving, discountAmount: extra.saleSaving, approvedById },
      });
    }
    for (const l of lines) {
      const { discount: d, promotion: p } = l.candidate;
      const counted = await tx.discount.updateMany({
        where: { id: d.id, ...(d.usageLimit != null ? { usageCount: { lt: d.usageLimit } } : {}) },
        data: { usageCount: { increment: 1 } },
      });
      if (!counted.count) throw new AppError('DISCOUNT_USED_UP', `"${d.name}" has just run out of uses`, HttpStatus.CONFLICT);
      if (p) {
        const pc = await tx.promotion.updateMany({
          where: { id: p.id, ...(p.usageLimit != null ? { usageCount: { lt: p.usageLimit } } : {}) },
          data: { usageCount: { increment: 1 } },
        });
        if (!pc.count) throw new AppError('PROMOTION_USED_UP', `Promotion "${p.name}" has just run out of uses`, HttpStatus.CONFLICT);
        await tx.promotionRedemption.create({ data: { tenantId, promotionId: p.id, memberId: sub.memberId, subscriptionId: sub.id } });
      }
      await tx.subscriptionDiscount.create({
        data: {
          tenantId,
          subscriptionId: sub.id,
          discountId: d.id,
          promotionId: p?.id ?? null,
          label: l.label.slice(0, 160),
          valueType: d.valueType,
          appliedValue: l.appliedValue,
          discountAmount: l.amount,
          reason: l.candidate.source === 'MANUAL' ? extra.reason : l.candidate.source === 'GROUP' ? 'Group default discount' : 'Promotion',
          approvedById,
        },
      });
    }
  }

  /** On cancel: give back the uses this subscription took. Lines stay as history. */
  async releaseUsage(tx: ScopedTx, subscriptionId: string) {
    const lines = await tx.subscriptionDiscount.findMany({ where: { subscriptionId, discountId: { not: null } } });
    for (const l of lines) {
      await tx.discount.updateMany({ where: { id: l.discountId!, usageCount: { gt: 0 } }, data: { usageCount: { decrement: 1 } } });
      if (l.promotionId) await tx.promotion.updateMany({ where: { id: l.promotionId, usageCount: { gt: 0 } }, data: { usageCount: { decrement: 1 } } });
    }
    return lines.length;
  }
}
