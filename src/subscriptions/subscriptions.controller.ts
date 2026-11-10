import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import type { z } from 'zod';
import { adjustSubscriptionSchema, createSubscriptionSchema, extendSubscriptionSchema, reasonSchema } from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { SubscriptionsService } from './subscriptions.service';

@Controller()
export class SubscriptionsController {
  constructor(private readonly subs: SubscriptionsService) {}

  @Post('members/:memberId/subscriptions/preview')
  @HttpCode(200)
  @RequirePermissions('subscriptions.manage')
  async preview(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body(new ZodPipe(createSubscriptionSchema)) body: z.infer<typeof createSubscriptionSchema>,
  ) {
    const { member, plan, ...rest } = await this.subs.preview(memberId, body);
    return { ...rest, planName: plan.name };
  }

  @Post('members/:memberId/subscriptions')
  @RequirePermissions('subscriptions.manage')
  create(
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body(new ZodPipe(createSubscriptionSchema)) body: z.infer<typeof createSubscriptionSchema>,
  ) {
    return this.subs.create(memberId, body);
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

  @Post('subscriptions/:id/suspend')
  @HttpCode(200)
  @RequirePermissions('subscriptions.adjust')
  suspend(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.subs.suspend(id, body.reason);
  }

  @Post('subscriptions/:id/resume')
  @HttpCode(200)
  @RequirePermissions('subscriptions.adjust')
  resume(@Param('id', ParseUUIDPipe) id: string) {
    return this.subs.resume(id);
  }

  @Post('subscriptions/:id/cancel')
  @HttpCode(200)
  @RequirePermissions('subscriptions.adjust')
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.subs.cancel(id, body.reason);
  }
}
