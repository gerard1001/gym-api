import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma, Promotion } from '@prisma/client';
import type { z } from 'zod';
import type { PromotionState, promotionListQuerySchema, promotionSchema, updatePromotionSchema, validatePromotionCodeSchema } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { summarize, SUBS_FOR_SUMMARY } from '../members/membership.util';
import { DISCOUNT_TARGETS, DiscountsService } from './discounts.service';

type CreateInput = z.infer<typeof promotionSchema>;
type UpdateInput = z.infer<typeof updatePromotionSchema>;

const WITH_DISCOUNT = { discount: { include: DISCOUNT_TARGETS } } as const;

/** DRAFT / PAUSED as set; otherwise SCHEDULED, EXPIRED or USED_UP from dates and usage, else ACTIVE. */
export function promotionState(p: Pick<Promotion, 'status' | 'validFrom' | 'validUntil' | 'usageLimit' | 'usageCount'>, today: string): PromotionState {
  if (p.status !== 'ACTIVE') return p.status === 'EXPIRED' ? 'EXPIRED' : p.status;
  const from = fromDbDate(p.validFrom);
  const until = fromDbDate(p.validUntil);
  if (from && from > today) return 'SCHEDULED';
  if (until && until < today) return 'EXPIRED';
  if (p.usageLimit != null && p.usageCount >= p.usageLimit) return 'USED_UP';
  return 'ACTIVE';
}

/**
 * Promotions: time-boxed offers on top of a discount (New Year, first month, students week…).
 * Status is derived from dates in the gym's timezone — no job is needed to switch them on/off.
 * Without a code a promotion applies automatically to eligible sales while ACTIVE.
 */
@Injectable()
export class PromotionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly discounts: DiscountsService,
  ) {}

  present(p: Promotion & { discount: Parameters<DiscountsService['present']>[0] }, today = gymToday()) {
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      code: p.code,
      /** No code: applied automatically to eligible sales. */
      automatic: !p.code,
      discount: this.discounts.present(p.discount),
      validFrom: fromDbDate(p.validFrom),
      validUntil: fromDbDate(p.validUntil),
      usageLimit: p.usageLimit,
      usageCount: p.usageCount,
      usesLeft: p.usageLimit == null ? null : Math.max(0, p.usageLimit - p.usageCount),
      perMemberLimit: p.perMemberLimit,
      audience: p.audience,
      isPublic: p.isPublic,
      status: p.status,
      state: promotionState(p, today),
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  }

  async list(query: z.infer<typeof promotionListQuerySchema>) {
    const today = gymToday();
    const rows = await this.prisma.db.promotion.findMany({
      where: query.q ? { OR: [{ name: { contains: query.q, mode: 'insensitive' } }, { code: { contains: query.q.toUpperCase() } }] } : {},
      include: WITH_DISCOUNT,
      orderBy: [{ validFrom: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
    });
    const items = rows.map((p) => this.present(p, today));
    return query.state === 'all' ? items : items.filter((p) => p.state === query.state);
  }

  /** Promotions running today (for the dashboard and the sale screen). */
  async active() {
    return (await this.list({ state: 'ACTIVE' })).map(({ discount, ...p }) => ({ ...p, discount: { id: discount.id, name: discount.name, label: discount.label } }));
  }

  async get(id: string) {
    const p = await this.prisma.db.promotion.findUnique({ where: { id }, include: WITH_DISCOUNT });
    if (!p) throw notFound('Promotion');
    const live = { promotionId: id, subscription: { status: { not: 'CANCELLED' as const } } };
    const [redemptions, newMembers, revenue, given] = await Promise.all([
      this.prisma.db.promotionRedemption.count({ where: live }),
      this.prisma.db.promotionRedemption.count({ where: { ...live, subscription: { status: { not: 'CANCELLED' }, kind: 'NEW' } } }),
      this.prisma.db.subscription.aggregate({ where: { status: { not: 'CANCELLED' }, redemptions: { some: { promotionId: id } } }, _sum: { price: true } }),
      this.prisma.db.subscriptionDiscount.aggregate({ where: { promotionId: id, subscription: { status: { not: 'CANCELLED' } } }, _sum: { discountAmount: true } }),
    ]);
    return {
      ...this.present(p),
      stats: { redemptions, newMembers, revenue: revenue._sum.price ?? 0, discountGiven: given._sum.discountAmount ?? 0 },
    };
  }

  private async assertCode(code: string | null | undefined, excludeId?: string) {
    if (!code) return;
    const clash = await this.prisma.db.promotion.findFirst({ where: { code, ...(excludeId ? { id: { not: excludeId } } : {}) } });
    if (clash) throw new AppError('DUPLICATE_CODE', `Code ${code} is already used by "${clash.name}"`, HttpStatus.CONFLICT, { fieldErrors: { code: 'Code already used' } });
  }

  private async assertDiscount(discountId: string, activating: boolean) {
    const d = await this.prisma.db.discount.findUnique({ where: { id: discountId } });
    if (!d) throw new AppError('DISCOUNT_NOT_FOUND', 'Discount not found', HttpStatus.BAD_REQUEST, { fieldErrors: { discountId: 'Unknown discount' } });
    if (d.status === 'ARCHIVED') throw new AppError('DISCOUNT_ARCHIVED', `"${d.name}" is archived`, HttpStatus.BAD_REQUEST, { fieldErrors: { discountId: 'Archived' } });
    if (activating && d.status !== 'ACTIVE') {
      throw new AppError('DISCOUNT_INACTIVE', `Activate "${d.name}" before running a promotion on it`, HttpStatus.BAD_REQUEST, { fieldErrors: { discountId: 'Inactive' } });
    }
  }

  private data(input: Partial<CreateInput>) {
    const d: Record<string, unknown> = { ...input };
    if ('validFrom' in input) d.validFrom = input.validFrom ? toDbDate(input.validFrom) : null;
    if ('validUntil' in input) d.validUntil = input.validUntil ? toDbDate(input.validUntil) : null;
    return d;
  }

  async create(input: CreateInput) {
    await this.assertDiscount(input.discountId, input.status === 'ACTIVE');
    await this.assertCode(input.code);
    return this.prisma.db.$transaction(async (tx) => {
      const p = await tx.promotion.create({
        data: { ...this.data(input), tenantId: currentTenant().id, createdById: ctx().userId ?? null } as Prisma.PromotionUncheckedCreateInput,
        include: WITH_DISCOUNT,
      });
      await this.audit.log({ action: 'promotion.created', entityType: 'Promotion', entityId: p.id, summary: `Created promotion "${p.name}"${p.code ? ` (${p.code})` : ''}`, after: input }, tx);
      return this.present(p);
    });
  }

  async update(id: string, input: UpdateInput) {
    const p = await this.prisma.db.promotion.findUnique({ where: { id } });
    if (!p) throw notFound('Promotion');
    const from = 'validFrom' in input ? input.validFrom : fromDbDate(p.validFrom);
    const until = 'validUntil' in input ? input.validUntil : fromDbDate(p.validUntil);
    if (from && until && until < from) throw new AppError('VALIDATION_FAILED', 'End must be on or after the start', HttpStatus.BAD_REQUEST, { fieldErrors: { validUntil: 'Before start' } });
    if (input.discountId && input.discountId !== p.discountId) {
      const used = await this.prisma.db.promotionRedemption.count({ where: { promotionId: id } });
      if (used) throw new AppError('PROMOTION_IN_USE', 'This promotion was already used — create a new one for a different discount', HttpStatus.CONFLICT);
    }
    const activating = input.status === 'ACTIVE' && p.status !== 'ACTIVE';
    if (input.discountId || activating) await this.assertDiscount(input.discountId ?? p.discountId, (input.status ?? p.status) === 'ACTIVE');
    if (input.code !== undefined && input.code !== p.code) await this.assertCode(input.code, id);
    const { before, after, changed } = diff({ ...p, validFrom: fromDbDate(p.validFrom), validUntil: fromDbDate(p.validUntil) }, input);
    if (!changed.length) return this.present(await this.prisma.db.promotion.findUniqueOrThrow({ where: { id }, include: WITH_DISCOUNT }));
    return this.prisma.db.$transaction(async (tx) => {
      const u = await tx.promotion.update({ where: { id }, data: this.data(input), include: WITH_DISCOUNT });
      const action = changed.includes('status') ? `promotion.${u.status.toLowerCase()}` : 'promotion.updated';
      await this.audit.log({ action, entityType: 'Promotion', entityId: id, summary: `Updated promotion "${u.name}" (${changed.join(', ')})`, before, after }, tx);
      return this.present(u);
    });
  }

  /** Check a code at the desk. With memberId it also checks audience and per-member limits. */
  async validateCode(input: z.infer<typeof validatePromotionCodeSchema>) {
    const today = gymToday();
    const p = await this.prisma.db.promotion.findFirst({ where: { code: input.code.toUpperCase() }, include: WITH_DISCOUNT });
    if (!p) throw new AppError('PROMOTION_CODE_INVALID', `"${input.code}" is not a valid code`, HttpStatus.NOT_FOUND);
    const promotion = this.present(p, today);
    const fail = (reason: string, message: string) => ({ valid: false, reason, message, promotion });
    if (promotion.state !== 'ACTIVE') return fail(`PROMOTION_${promotion.state}`, `"${p.name}" is ${promotion.state.toLowerCase().replace('_', ' ')}`);
    if (promotion.discount.state !== 'ACTIVE') return fail('DISCOUNT_UNAVAILABLE', `The discount behind "${p.name}" is not available`);
    if (input.memberId) {
      const m = await this.prisma.db.member.findUnique({ where: { id: input.memberId }, include: { subscriptions: SUBS_FOR_SUMMARY } });
      if (!m) throw notFound('Member');
      const live = m.subscriptions.filter((s) => s.status !== 'CANCELLED');
      const summary = summarize(m.subscriptions, today, currentTenant().expiringSoonDays);
      if (p.audience === 'NEW_MEMBERS' && live.length) return fail('NEW_MEMBERS_ONLY', `"${p.name}" is for new members only`);
      if (p.audience === 'RETURNING' && !(live.length && summary.status === 'EXPIRED')) return fail('RETURNING_ONLY', `"${p.name}" is for returning members only`);
      if (p.perMemberLimit != null) {
        const used = await this.prisma.db.promotionRedemption.count({ where: { promotionId: p.id, memberId: m.id, subscription: { status: { not: 'CANCELLED' } } } });
        if (used >= p.perMemberLimit) return fail('PROMOTION_MEMBER_LIMIT', `This member already used "${p.name}"`);
      }
    }
    return { valid: true, reason: null, message: `${promotion.discount.label} — ${p.name}`, promotion };
  }
}
