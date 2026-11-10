import { HttpStatus, Injectable } from '@nestjs/common';
import type { MembershipPlan, PlanPriceOption } from '@prisma/client';
import type { z } from 'zod';
import {
  durationLabel,
  priceOptionIssues,
  type planSchema,
  type priceOptionSchema,
  type updatePlanSchema,
  type updatePriceOptionSchema,
} from '../shared';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { currentTenant, gymToday } from '../common/request-context';
import { toDbDate } from '../common/db-dates';

type PlanInput = z.infer<typeof planSchema>;
type PlanUpdate = z.infer<typeof updatePlanSchema>;
type OptionInput = z.infer<typeof priceOptionSchema>;
type OptionUpdate = z.infer<typeof updatePriceOptionSchema>;
type DurationUnit = MembershipPlan['durationUnit'];

/** Typical Rwandan gym price points (RWF) to get a new gym started; editable afterwards. */
const STARTER_PLANS_RWF = [
  { name: 'Daily pass', price: 3_000, durationValue: 1, durationUnit: 'DAY' as const },
  { name: 'Weekly', price: 12_000, durationValue: 1, durationUnit: 'WEEK' as const },
  { name: 'Monthly', price: 30_000, durationValue: 1, durationUnit: 'MONTH' as const },
  { name: 'Quarterly', price: 80_000, durationValue: 3, durationUnit: 'MONTH' as const },
  { name: 'Semiannual', price: 150_000, durationValue: 6, durationUnit: 'MONTH' as const },
  { name: 'Annual', price: 280_000, durationValue: 1, durationUnit: 'YEAR' as const },
];

const OPTION_ORDER = [{ status: 'asc' as const }, { sortOrder: 'asc' as const }, { basePrice: 'asc' as const }];

/** The option a plan's legacy price/duration describe: 1 day = day pass, anything else = a period. */
function optionFromDuration(price: number, durationValue: number, durationUnit: DurationUnit) {
  const dayPass = durationUnit === 'DAY' && durationValue === 1;
  return {
    label: dayPass ? 'Day pass' : durationLabel(durationValue, durationUnit),
    pricingKind: dayPass ? ('DAY_PASS' as const) : ('PERIOD' as const),
    durationValue,
    durationUnit,
    basePrice: price,
  };
}

/** What the plan's legacy columns should hold for its default option. */
function legacyFields(o: Pick<PlanPriceOption, 'pricingKind' | 'durationValue' | 'durationUnit' | 'validityDays' | 'basePrice' | 'salePrice'>) {
  const price = o.salePrice ?? o.basePrice;
  if (o.pricingKind === 'PERIOD') return { price, durationValue: o.durationValue!, durationUnit: o.durationUnit! };
  if (o.pricingKind === 'VISIT_PACK') return { price, durationValue: o.validityDays!, durationUnit: 'DAY' as const };
  return { price, durationValue: 1, durationUnit: 'DAY' as const };
}

/** Normalises kind-specific fields so a day pass never carries visit limits etc. */
function cleanOption<T extends Partial<OptionInput>>(o: T & { pricingKind: OptionInput['pricingKind'] }) {
  return {
    ...o,
    durationValue: o.pricingKind === 'PERIOD' ? o.durationValue : o.pricingKind === 'DAY_PASS' ? 1 : null,
    durationUnit: o.pricingKind === 'PERIOD' ? o.durationUnit : o.pricingKind === 'DAY_PASS' ? ('DAY' as const) : null,
    visitLimit: o.pricingKind === 'VISIT_PACK' ? o.visitLimit : null,
    validityDays: o.pricingKind === 'VISIT_PACK' ? o.validityDays : null,
  };
}

/**
 * Membership plans and their price options. A plan ("Gold", "Students") can be sold as several
 * options: 1 month, 3 months, a day pass, a 10-visit pack. Each plan has exactly one default
 * option, mirrored into the plan's legacy price/duration columns.
 */
@Injectable()
export class PlansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  presentOption(o: PlanPriceOption) {
    return {
      id: o.id,
      planId: o.planId,
      label: o.label,
      pricingKind: o.pricingKind,
      durationValue: o.durationValue,
      durationUnit: o.durationUnit,
      visitLimit: o.visitLimit,
      validityDays: o.validityDays,
      basePrice: o.basePrice,
      salePrice: o.salePrice,
      /** What it sells for before any special price: salePrice when set, else basePrice. */
      price: o.salePrice ?? o.basePrice,
      currency: o.currency,
      isDefault: o.isDefault,
      status: o.status,
      sortOrder: o.sortOrder,
    };
  }

  private present(plan: MembershipPlan & { priceOptions: PlanPriceOption[] }, activeMembers?: number) {
    const { priceOptions, ...p } = plan;
    return { ...p, options: priceOptions.map((o) => this.presentOption(o)), ...(activeMembers !== undefined ? { activeMembers } : {}) };
  }

  async list(includeArchived: boolean) {
    const today = toDbDate(gymToday());
    const plans = await this.prisma.db.membershipPlan.findMany({
      where: includeArchived ? {} : { status: 'ACTIVE' },
      include: { priceOptions: { where: includeArchived ? {} : { status: 'ACTIVE' }, orderBy: OPTION_ORDER } },
      orderBy: [{ status: 'asc' }, { price: 'asc' }],
    });
    const active = await this.prisma.db.subscription.groupBy({
      by: ['planId'],
      where: { status: 'ACTIVE', startDate: { lte: today }, endDate: { gte: today } },
      _count: { _all: true },
    });
    const counts = new Map(active.map((a) => [a.planId, a._count._all]));
    return plans.map((p) => this.present(p, counts.get(p.id) ?? 0));
  }

  async get(id: string) {
    const plan = await this.prisma.db.membershipPlan.findUnique({ where: { id }, include: { priceOptions: { orderBy: OPTION_ORDER } } });
    if (!plan) throw notFound('Plan');
    return this.present(plan);
  }

  private async load(id: string) {
    const plan = await this.prisma.db.membershipPlan.findUnique({ where: { id } });
    if (!plan) throw notFound('Plan');
    return plan;
  }

  async create(input: PlanInput) {
    await this.assertUniqueName(input.name);
    const tenant = currentTenant();
    return this.prisma.db.$transaction(async (tx) => {
      const plan = await tx.membershipPlan.create({ data: { ...input, tenantId: tenant.id } });
      await tx.planPriceOption.create({
        data: {
          ...optionFromDuration(input.price, input.durationValue, input.durationUnit),
          tenantId: tenant.id,
          planId: plan.id,
          currency: tenant.currency,
          isDefault: true,
        },
      });
      await this.audit.log({ action: 'plan.created', entityType: 'MembershipPlan', entityId: plan.id, summary: `Created plan "${plan.name}"`, after: input }, tx);
      return this.presentFull(tx, plan.id);
    });
  }

  async starterSet() {
    const existing = await this.prisma.db.membershipPlan.count();
    if (existing > 0) throw new AppError('PLANS_EXIST', 'Starter plans can only be added before you create your own plans');
    const tenant = currentTenant();
    if (tenant.currency !== 'RWF') throw new AppError('CURRENCY', 'Starter prices are only available for RWF — create your plans manually');
    await this.prisma.db.$transaction(async (tx) => {
      for (const p of STARTER_PLANS_RWF) {
        const plan = await tx.membershipPlan.create({ data: { ...p, tenantId: tenant.id, benefits: ['Gym floor access'] } });
        await tx.planPriceOption.create({
          data: { ...optionFromDuration(p.price, p.durationValue, p.durationUnit), tenantId: tenant.id, planId: plan.id, currency: tenant.currency, isDefault: true },
        });
      }
      await this.audit.log({ action: 'plan.starter_set', entityType: 'MembershipPlan', summary: 'Added starter membership plans' }, tx);
    });
    return this.list(false);
  }

  /** Price and duration changes edit the default option. Existing subscriptions keep their snapshot. */
  async update(id: string, input: PlanUpdate) {
    const plan = await this.load(id);
    if (input.name && input.name.toLowerCase() !== plan.name.toLowerCase()) await this.assertUniqueName(input.name, id);
    const { before, after, changed } = diff(plan, input);
    if (!changed.length) return this.get(id);
    const pricingChanged = ['price', 'durationValue', 'durationUnit'].some((f) => changed.includes(f));
    const def = pricingChanged ? await this.prisma.db.planPriceOption.findFirst({ where: { planId: id, isDefault: true } }) : null;
    if (def?.pricingKind === 'VISIT_PACK' && (changed.includes('durationValue') || changed.includes('durationUnit'))) {
      throw new AppError('DEFAULT_IS_VISIT_PACK', "This plan's default option is a visit pack — edit the option instead", HttpStatus.CONFLICT);
    }
    return this.prisma.db.$transaction(async (tx) => {
      const updated = await tx.membershipPlan.update({ where: { id }, data: input });
      if (def) {
        const next = optionFromDuration(updated.price, updated.durationValue, updated.durationUnit);
        const wasAutoLabel = def.label === optionFromDuration(def.basePrice, plan.durationValue, plan.durationUnit).label;
        const data =
          def.pricingKind === 'VISIT_PACK'
            ? { basePrice: updated.price, salePrice: null }
            : { ...next, label: wasAutoLabel ? next.label : def.label, salePrice: null, visitLimit: null, validityDays: null };
        if ('label' in data) await this.assertUniqueLabel(tx, id, data.label, def.id);
        await tx.planPriceOption.update({ where: { id: def.id }, data });
      }
      await this.audit.log(
        { action: 'plan.updated', entityType: 'MembershipPlan', entityId: id, summary: `Updated plan "${updated.name}" (${changed.join(', ')})`, before, after },
        tx,
      );
      return this.presentFull(tx, id);
    });
  }

  // ---------- Price options ----------

  async addOption(planId: string, input: OptionInput) {
    const plan = await this.load(planId);
    const tenant = currentTenant();
    const data = cleanOption(input);
    return this.prisma.db.$transaction(async (tx) => {
      await this.assertUniqueLabel(tx, planId, data.label);
      if (data.isDefault) await tx.planPriceOption.updateMany({ where: { planId, isDefault: true }, data: { isDefault: false } });
      const o = await tx.planPriceOption.create({ data: { ...data, isDefault: !!data.isDefault, tenantId: tenant.id, planId, currency: tenant.currency } });
      if (o.isDefault) await tx.membershipPlan.update({ where: { id: planId }, data: legacyFields(o) });
      await this.audit.log(
        { action: 'plan.option_added', entityType: 'MembershipPlan', entityId: planId, summary: `Added "${o.label}" to plan "${plan.name}"`, after: input },
        tx,
      );
      return this.presentOption(o);
    });
  }

  async updateOption(planId: string, optionId: string, input: OptionUpdate) {
    const plan = await this.load(planId);
    const option = await this.prisma.db.planPriceOption.findUnique({ where: { id: optionId } });
    if (!option) throw notFound('Price option');
    if (option.planId !== planId) {
      throw new AppError('OPTION_NOT_ON_PLAN', `"${option.label}" belongs to another plan, not "${plan.name}"`, HttpStatus.NOT_FOUND);
    }

    const merged = cleanOption({ ...option, ...input, pricingKind: input.pricingKind ?? option.pricingKind });
    const issues = priceOptionIssues(merged);
    if (Object.keys(issues).length) throw new AppError('VALIDATION_FAILED', Object.values(issues)[0], HttpStatus.BAD_REQUEST, { fieldErrors: issues });
    const archiving = merged.status === 'ARCHIVED';
    if (archiving && (option.isDefault || input.isDefault)) {
      throw new AppError('DEFAULT_OPTION', 'Make another option the default before archiving this one', HttpStatus.CONFLICT);
    }
    if (option.isDefault && input.isDefault === false) {
      throw new AppError('DEFAULT_OPTION', 'A plan needs a default option — make another option the default instead', HttpStatus.CONFLICT);
    }

    const data = {
      label: merged.label,
      pricingKind: merged.pricingKind,
      durationValue: merged.durationValue,
      durationUnit: merged.durationUnit,
      visitLimit: merged.visitLimit,
      validityDays: merged.validityDays,
      basePrice: merged.basePrice,
      salePrice: merged.salePrice,
      isDefault: merged.isDefault,
      sortOrder: merged.sortOrder,
      status: merged.status,
    };
    const { before, after, changed } = diff(option, data);
    if (!changed.length) return this.presentOption(option);
    return this.prisma.db.$transaction(async (tx) => {
      if (changed.includes('label')) await this.assertUniqueLabel(tx, planId, data.label, optionId);
      if (data.isDefault && !option.isDefault) {
        await tx.planPriceOption.updateMany({ where: { planId, isDefault: true }, data: { isDefault: false } });
      }
      const o = await tx.planPriceOption.update({ where: { id: optionId }, data });
      if (o.isDefault) await tx.membershipPlan.update({ where: { id: planId }, data: legacyFields(o) });
      await this.audit.log(
        {
          action: archiving && option.status !== 'ARCHIVED' ? 'plan.option_archived' : 'plan.option_updated',
          entityType: 'MembershipPlan',
          entityId: planId,
          summary: `Updated "${o.label}" on plan "${plan.name}" (${changed.join(', ')})`,
          before,
          after,
        },
        tx,
      );
      return this.presentOption(o);
    });
  }

  // ---------- Helpers ----------

  private async presentFull(tx: ScopedTx, id: string) {
    const plan = await tx.membershipPlan.findUniqueOrThrow({ where: { id }, include: { priceOptions: { orderBy: OPTION_ORDER } } });
    return this.present(plan);
  }

  private async assertUniqueName(name: string, excludeId?: string) {
    const clash = await this.prisma.db.membershipPlan.findFirst({
      where: { name: { equals: name, mode: 'insensitive' }, status: 'ACTIVE', ...(excludeId ? { id: { not: excludeId } } : {}) },
    });
    if (clash) throw new AppError('DUPLICATE_PLAN', `A plan named "${clash.name}" already exists`, HttpStatus.CONFLICT, { fieldErrors: { name: 'Name already used' } });
  }

  private async assertUniqueLabel(tx: ScopedTx, planId: string, label: string, excludeId?: string) {
    const clash = await tx.planPriceOption.findFirst({
      where: { planId, label: { equals: label, mode: 'insensitive' }, ...(excludeId ? { id: { not: excludeId } } : {}) },
    });
    if (clash) {
      throw new AppError('DUPLICATE_OPTION', `This plan already has an option named "${clash.label}"`, HttpStatus.CONFLICT, {
        fieldErrors: { label: 'Name already used' },
      });
    }
  }
}
