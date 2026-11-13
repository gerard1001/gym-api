import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { planSchema, priceOptionSchema, updatePlanSchema, updatePriceOptionSchema } from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { PlansService } from './plans.service';
import { BillingArea } from '../saas/saas.guard';

@Controller('plans')
@BillingArea('sales')
export class PlansController {
  constructor(private readonly plans: PlansService) {}

  /** Active plans with their active price options; `includeArchived=true` returns everything. */
  @Get()
  list(@Query('includeArchived') includeArchived?: string) {
    return this.plans.list(includeArchived === 'true');
  }

  @Post()
  @RequirePermissions('plans.manage')
  create(@Body(new ZodPipe(planSchema)) body: z.infer<typeof planSchema>) {
    return this.plans.create(body);
  }

  @Post('starter-set')
  @RequirePermissions('plans.manage')
  starterSet() {
    return this.plans.starterSet();
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.plans.get(id);
  }

  @Patch(':id')
  @RequirePermissions('plans.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updatePlanSchema)) body: z.infer<typeof updatePlanSchema>) {
    return this.plans.update(id, body);
  }

  @Post(':id/options')
  @RequirePermissions('plans.manage')
  addOption(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(priceOptionSchema)) body: z.infer<typeof priceOptionSchema>) {
    return this.plans.addOption(id, body);
  }

  /** Edit, archive (`status: "ARCHIVED"`) or make default (`isDefault: true`). */
  @Patch(':id/options/:optionId')
  @RequirePermissions('plans.manage')
  updateOption(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('optionId', ParseUUIDPipe) optionId: string,
    @Body(new ZodPipe(updatePriceOptionSchema)) body: z.infer<typeof updatePriceOptionSchema>,
  ) {
    return this.plans.updateOption(id, optionId, body);
  }
}
