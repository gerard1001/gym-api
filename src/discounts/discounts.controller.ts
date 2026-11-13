import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import {
  discountListQuerySchema,
  discountSchema,
  promotionListQuerySchema,
  promotionSchema,
  updateDiscountSchema,
  updatePromotionSchema,
  validatePromotionCodeSchema,
} from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { DiscountsService } from './discounts.service';
import { PromotionsService } from './promotions.service';
import { BillingArea } from '../saas/saas.guard';

/** Reading needs subscriptions.manage (the sale screen picks from these); changes need discounts.manage. */
@Controller('discounts')
@BillingArea('sales')
export class DiscountsController {
  constructor(private readonly discounts: DiscountsService) {}

  @Get()
  @RequirePermissions('subscriptions.manage')
  list(@Query(new ZodPipe(discountListQuerySchema)) query: z.infer<typeof discountListQuerySchema>) {
    return this.discounts.list(query);
  }

  @Post()
  @RequirePermissions('discounts.manage')
  create(@Body(new ZodPipe(discountSchema)) body: z.infer<typeof discountSchema>) {
    return this.discounts.create(body);
  }

  @Get(':id')
  @RequirePermissions('subscriptions.manage')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.discounts.get(id);
  }

  @Patch(':id')
  @RequirePermissions('discounts.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateDiscountSchema)) body: z.infer<typeof updateDiscountSchema>) {
    return this.discounts.update(id, body);
  }
}

@Controller('promotions')
@BillingArea('sales')
export class PromotionsController {
  constructor(private readonly promotions: PromotionsService) {}

  @Get()
  @RequirePermissions('subscriptions.manage')
  list(@Query(new ZodPipe(promotionListQuerySchema)) query: z.infer<typeof promotionListQuerySchema>) {
    return this.promotions.list(query);
  }

  @Get('active')
  @RequirePermissions('members.view')
  active() {
    return this.promotions.active();
  }

  @Post('validate-code')
  @HttpCode(200)
  @RequirePermissions('subscriptions.manage')
  validateCode(@Body(new ZodPipe(validatePromotionCodeSchema)) body: z.infer<typeof validatePromotionCodeSchema>) {
    return this.promotions.validateCode(body);
  }

  @Post()
  @RequirePermissions('discounts.manage')
  create(@Body(new ZodPipe(promotionSchema)) body: z.infer<typeof promotionSchema>) {
    return this.promotions.create(body);
  }

  /** Includes performance: redemptions, new members, revenue, discount given. */
  @Get(':id')
  @RequirePermissions('subscriptions.manage')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.promotions.get(id);
  }

  @Patch(':id')
  @RequirePermissions('discounts.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updatePromotionSchema)) body: z.infer<typeof updatePromotionSchema>) {
    return this.promotions.update(id, body);
  }
}
