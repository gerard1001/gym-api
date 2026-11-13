import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { billingAccountListQuerySchema, billingAccountSchema, updateBillingAccountSchema } from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { BillingAccountsService } from './billing-accounts.service';
import { BillingArea } from '../saas/saas.guard';

/** Reading needs payments.view; changes need billing.manage. */
@Controller('billing-accounts')
@BillingArea('sales')
export class BillingAccountsController {
  constructor(private readonly accounts: BillingAccountsService) {}

  @Get()
  @RequirePermissions('payments.view')
  list(@Query(new ZodPipe(billingAccountListQuerySchema)) query: z.infer<typeof billingAccountListQuerySchema>) {
    return this.accounts.list(query);
  }

  @Post()
  @RequirePermissions('billing.manage')
  create(@Body(new ZodPipe(billingAccountSchema)) body: z.infer<typeof billingAccountSchema>) {
    return this.accounts.create(body);
  }

  @Get(':id')
  @RequirePermissions('payments.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.accounts.get(id);
  }

  @Patch(':id')
  @RequirePermissions('billing.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateBillingAccountSchema)) body: z.infer<typeof updateBillingAccountSchema>) {
    return this.accounts.update(id, body);
  }
}
