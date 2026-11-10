import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { planSchema, updatePlanSchema } from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { AppError, notFound } from '../common/errors';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { currentTenant, gymToday } from '../common/request-context';
import { toDbDate } from '../common/db-dates';

/** Typical Rwandan gym price points (RWF) to get a new gym started; editable afterwards. */
const STARTER_PLANS_RWF = [
  { name: 'Daily pass', price: 3_000, durationValue: 1, durationUnit: 'DAY' as const },
  { name: 'Weekly', price: 12_000, durationValue: 1, durationUnit: 'WEEK' as const },
  { name: 'Monthly', price: 30_000, durationValue: 1, durationUnit: 'MONTH' as const },
  { name: 'Quarterly', price: 80_000, durationValue: 3, durationUnit: 'MONTH' as const },
  { name: 'Semiannual', price: 150_000, durationValue: 6, durationUnit: 'MONTH' as const },
  { name: 'Annual', price: 280_000, durationValue: 1, durationUnit: 'YEAR' as const },
];

@Controller('plans')
export class PlansController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list(@Query('includeArchived') includeArchived?: string) {
    const today = toDbDate(gymToday());
    const plans = await this.prisma.db.membershipPlan.findMany({
      where: includeArchived === 'true' ? {} : { status: 'ACTIVE' },
      orderBy: [{ status: 'asc' }, { price: 'asc' }],
    });
    const active = await this.prisma.db.subscription.groupBy({
      by: ['planId'],
      where: { status: 'ACTIVE', startDate: { lte: today }, endDate: { gte: today } },
      _count: { _all: true },
    });
    const counts = new Map(active.map((a) => [a.planId, a._count._all]));
    return plans.map((p) => ({ ...p, activeMembers: counts.get(p.id) ?? 0 }));
  }

  @Post()
  @RequirePermissions('plans.manage')
  async create(@Body(new ZodPipe(planSchema)) body: z.infer<typeof planSchema>) {
    await this.assertUniqueName(body.name);
    return this.prisma.db.$transaction(async (tx) => {
      const plan = await tx.membershipPlan.create({ data: { ...body, tenantId: currentTenant().id } });
      await this.audit.log({ action: 'plan.created', entityType: 'MembershipPlan', entityId: plan.id, summary: `Created plan "${plan.name}"`, after: body }, tx);
      return plan;
    });
  }

  @Post('starter-set')
  @RequirePermissions('plans.manage')
  async starterSet() {
    const existing = await this.prisma.db.membershipPlan.count();
    if (existing > 0) throw new AppError('PLANS_EXIST', 'Starter plans can only be added before you create your own plans');
    const factor = currentTenant().currency === 'RWF' ? 1 : null;
    if (!factor) throw new AppError('CURRENCY', 'Starter prices are only available for RWF — create your plans manually');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.membershipPlan.createMany({
        data: STARTER_PLANS_RWF.map((p) => ({ ...p, tenantId: currentTenant().id, benefits: ['Gym floor access'] })),
      });
      await this.audit.log({ action: 'plan.starter_set', entityType: 'MembershipPlan', summary: 'Added starter membership plans' }, tx);
    });
    return this.list();
  }

  @Patch(':id')
  @RequirePermissions('plans.manage')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updatePlanSchema)) body: z.infer<typeof updatePlanSchema>) {
    const plan = await this.prisma.db.membershipPlan.findUnique({ where: { id } });
    if (!plan) throw notFound('Plan');
    if (body.name && body.name.toLowerCase() !== plan.name.toLowerCase()) await this.assertUniqueName(body.name);
    const { before, after, changed } = diff(plan, body);
    if (!changed.length) return plan;
    // Price changes never touch existing subscriptions: they snapshot their own price.
    return this.prisma.db.$transaction(async (tx) => {
      const updated = await tx.membershipPlan.update({ where: { id }, data: body });
      await this.audit.log(
        { action: 'plan.updated', entityType: 'MembershipPlan', entityId: id, summary: `Updated plan "${updated.name}" (${changed.join(', ')})`, before, after },
        tx,
      );
      return updated;
    });
  }

  private async assertUniqueName(name: string) {
    const clash = await this.prisma.db.membershipPlan.findFirst({ where: { name: { equals: name, mode: 'insensitive' }, status: 'ACTIVE' } });
    if (clash) throw new AppError('DUPLICATE_PLAN', `A plan named "${clash.name}" already exists`, 409, { fieldErrors: { name: 'Name already used' } });
  }
}
