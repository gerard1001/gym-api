import { Body, Controller, Header, Res, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import {
  allocatePaymentSchema,
  applyCreditSchema,
  approveRefundSchema,
  createPaymentSchema,
  paymentListQuerySchema,
  reasonSchema,
  refundListQuerySchema,
  refundPaymentSchema,
  unallocatePaymentSchema,
  updatePaymentSchema,
} from '../shared';
import type { Response } from 'express';
import { RequirePermissions } from '../common/decorators';
import { gymToday } from '../common/request-context';
import { ZodPipe } from '../common/zod.pipe';
import { PaymentsService } from './payments.service';
import { RefundsService } from './refunds.service';
import { BillingArea } from '../saas/saas.guard';

@Controller('payments')
@BillingArea('payments')
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly refunds: RefundsService,
  ) {}

  @Get()
  @RequirePermissions('payments.view')
  list(@Query(new ZodPipe(paymentListQuerySchema)) q: z.infer<typeof paymentListQuerySchema>) {
    return this.payments.list(q);
  }

  /**
   * Spreadsheet of payments, same filters as the list. Needs reports.view too: a download over any
   * period is revenue (the list's totals for staff without it cover today only).
   */
  @Get('export.csv')
  @RequirePermissions('payments.view', 'reports.view')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async export(@Query(new ZodPipe(paymentListQuerySchema)) q: z.infer<typeof paymentListQuerySchema>, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Content-Disposition', `attachment; filename="payments-${q.from ?? 'all'}-to-${q.to ?? gymToday()}.csv"`);
    return this.payments.exportCsv(q);
  }

  /** Send an `Idempotency-Key` header so a double-click or retried request records the payment once. */
  @Post()
  @RequirePermissions('payments.record')
  create(@Body(new ZodPipe(createPaymentSchema)) body: z.infer<typeof createPaymentSchema>, @Headers('idempotency-key') key?: string) {
    return this.payments.create(body, key);
  }

  /** Settle a member's or account's unpaid memberships from their credit. */
  @Post('apply-credit')
  @HttpCode(200)
  @RequirePermissions('payments.record')
  applyCredit(@Body(new ZodPipe(applyCreditSchema)) body: z.infer<typeof applyCreditSchema>) {
    return this.payments.applyCredit(body);
  }

  @Get(':id')
  @RequirePermissions('payments.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.payments.get(id);
  }

  @Get(':id/receipt')
  @RequirePermissions('payments.view')
  receipt(@Param('id', ParseUUIDPipe) id: string) {
    return this.payments.receipt(id);
  }

  /** Correct the reference / notes. */
  @Patch(':id')
  @RequirePermissions('payments.reverse')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updatePaymentSchema)) body: z.infer<typeof updatePaymentSchema>) {
    return this.payments.update(id, body);
  }

  @Post(':id/reverse')
  @HttpCode(200)
  @RequirePermissions('payments.reverse')
  reverse(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.payments.reverse(id, body.reason);
  }

  @Post(':id/allocate')
  @HttpCode(200)
  @RequirePermissions('payments.record')
  allocate(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(allocatePaymentSchema)) body: z.infer<typeof allocatePaymentSchema>) {
    return this.payments.allocate(id, body);
  }

  @Post(':id/unallocate')
  @HttpCode(200)
  @RequirePermissions('payments.reverse')
  unallocate(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(unallocatePaymentSchema)) body: z.infer<typeof unallocatePaymentSchema>) {
    return this.payments.unallocate(id, body);
  }

  /**
   * Refund part or all of a payment. With `payments.reverse` it is recorded as done; with only
   * `payments.record` it becomes a request for an owner/admin to approve.
   */
  @Post(':id/refunds')
  @RequirePermissions('payments.record')
  refund(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(refundPaymentSchema)) body: z.infer<typeof refundPaymentSchema>,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.refunds.create(id, body, key);
  }
}

@Controller('refunds')
@BillingArea('payments')
export class RefundsController {
  constructor(private readonly refunds: RefundsService) {}

  /** `?status=REQUESTED` is the approval queue. */
  @Get()
  @RequirePermissions('payments.view')
  list(@Query(new ZodPipe(refundListQuerySchema)) q: z.infer<typeof refundListQuerySchema>) {
    return this.refunds.list(q);
  }

  @Get(':id')
  @RequirePermissions('payments.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.refunds.get(id);
  }

  /** The money was handed back. */
  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermissions('payments.reverse')
  approve(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(approveRefundSchema)) body: z.infer<typeof approveRefundSchema>) {
    return this.refunds.approve(id, body);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermissions('payments.reverse')
  reject(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.refunds.reject(id, body.reason);
  }
}
