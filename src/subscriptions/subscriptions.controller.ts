import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import {
  adjustSubscriptionSchema,
  createFreezeSchema,
  createSubscriptionSchema,
  endFreezeSchema,
  extendSubscriptionSchema,
  membershipOverlapQuerySchema,
  reasonSchema,
  unfreezeDaysSchema,
} from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { SubscriptionsService } from './subscriptions.service';
import { FreezesService } from './freezes.service';
import { BillingArea } from '../saas/saas.guard';

@Controller()
@BillingArea('sales')
export class SubscriptionsController {
  constructor(
    private readonly subs: SubscriptionsService,
    private readonly freezes: FreezesService,
  ) {}

  @Post('members/:memberId/subscriptions/preview')
  @HttpCode(200)
  @RequirePermissions('subscriptions.manage')
  async preview(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body(new ZodPipe(createSubscriptionSchema)) body: z.infer<typeof createSubscriptionSchema>,
  ) {
    return this.subs.presentPreview(await this.subs.preview(memberId, body));
  }

  @Post('members/:memberId/subscriptions')
  @RequirePermissions('subscriptions.manage')
  create(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body(new ZodPipe(createSubscriptionSchema)) body: z.infer<typeof createSubscriptionSchema>,
  ) {
    return this.subs.create(memberId, body);
  }

  /** Members whose live memberships overlap (for clean-up). Declared before subscriptions/:id. */
  @Get('subscriptions/overlaps')
  @RequirePermissions('members.view')
  overlaps(@Query(new ZodPipe(membershipOverlapQuerySchema)) q: z.infer<typeof membershipOverlapQuerySchema>) {
    return this.subs.overlapReport(q);
  }

  /** One membership with its freezes and date-change history. */
  @Get('subscriptions/:id')
  @RequirePermissions('members.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.subs.get(id);
  }

  @Post('subscriptions/:id/extend')
  @HttpCode(200)
  @RequirePermissions('subscriptions.adjust')
  extend(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(extendSubscriptionSchema)) body: z.infer<typeof extendSubscriptionSchema>) {
    return this.subs.extend(id, body);
  }

  @Post('subscriptions/:id/adjust')
  @HttpCode(200)
  @RequirePermissions('subscriptions.adjust')
  adjust(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(adjustSubscriptionSchema)) body: z.infer<typeof adjustSubscriptionSchema>) {
    return this.subs.adjust(id, body);
  }

  @Post('subscriptions/:id/cancel')
  @HttpCode(200)
  @RequirePermissions('subscriptions.adjust')
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.subs.cancel(id, body.reason);
  }

  // ---------- Freezes ----------

  @Get('subscriptions/:id/freezes')
  @RequirePermissions('members.view')
  listFreezes(@Param('id', ParseUUIDPipe) id: string) {
    return this.freezes.list(id);
  }

  @Post('subscriptions/:id/freezes')
  @RequirePermissions('subscriptions.adjust')
  createFreeze(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(createFreezeSchema)) body: z.infer<typeof createFreezeSchema>) {
    return this.freezes.create(id, body);
  }

  @Post('subscriptions/:id/freezes/:freezeId/end')
  @HttpCode(200)
  @RequirePermissions('subscriptions.adjust')
  endFreeze(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('freezeId', ParseUUIDPipe) freezeId: string,
    @Body(new ZodPipe(endFreezeSchema)) body: z.infer<typeof endFreezeSchema>,
  ) {
    return this.freezes.end(id, freezeId, body);
  }

  /** Unfreeze some days (shortens, splits or removes the freeze). */
  @Post('subscriptions/:id/freezes/:freezeId/unfreeze-days')
  @HttpCode(200)
  @RequirePermissions('subscriptions.adjust')
  unfreezeDays(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('freezeId', ParseUUIDPipe) freezeId: string,
    @Body(new ZodPipe(unfreezeDaysSchema)) body: z.infer<typeof unfreezeDaysSchema>,
  ) {
    return this.freezes.unfreezeDays(id, freezeId, body);
  }

  @Post('subscriptions/:id/freezes/:freezeId/cancel')
  @HttpCode(200)
  @RequirePermissions('subscriptions.adjust')
  cancelFreeze(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('freezeId', ParseUUIDPipe) freezeId: string,
    @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>,
  ) {
    return this.freezes.cancel(id, freezeId, body.reason);
  }

  /** Legacy: open-ended freeze from today. Prefer POST /subscriptions/:id/freezes. */
  @Post('subscriptions/:id/suspend')
  @HttpCode(200)
  @RequirePermissions('subscriptions.adjust')
  suspend(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.freezes.suspend(id, body.reason);
  }

  /** Legacy: ends today's freeze. Prefer POST /subscriptions/:id/freezes/:freezeId/end. */
  @Post('subscriptions/:id/resume')
  @HttpCode(200)
  @RequirePermissions('subscriptions.adjust')
  resume(@Param('id', ParseUUIDPipe) id: string) {
    return this.freezes.resume(id);
  }
}
