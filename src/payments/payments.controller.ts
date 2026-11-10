import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { createPaymentSchema, paymentListQuerySchema, reasonSchema, refundPaymentSchema } from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { PaymentsService } from './payments.service';

@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get()
  @RequirePermissions('payments.view')
  list(@Query(new ZodPipe(paymentListQuerySchema)) q: z.infer<typeof paymentListQuerySchema>) {
    return this.payments.list(q);
  }

  /** Send an `Idempotency-Key` header so a double-click or retried request records the payment once. */
  @Post()
  @RequirePermissions('payments.record')
  create(@Body(new ZodPipe(createPaymentSchema)) body: z.infer<typeof createPaymentSchema>, @Headers('idempotency-key') key?: string) {
    return this.payments.create(body, key);
  }

  @Post(':id/reverse')
  @HttpCode(200)
  @RequirePermissions('payments.reverse')
  reverse(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.payments.reverse(id, body.reason);
  }

  @Post(':id/refund')
  @RequirePermissions('payments.reverse')
  refund(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(refundPaymentSchema)) body: z.infer<typeof refundPaymentSchema>) {
    return this.payments.refund(id, body);
  }
}
