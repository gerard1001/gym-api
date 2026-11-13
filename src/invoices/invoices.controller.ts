import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import {
  addInvoiceLinesSchema,
  createInvoiceSchema,
  invoiceListQuerySchema,
  issueInvoiceSchema,
  payInvoiceSchema,
  reasonSchema,
  statementQuerySchema,
  updateInvoiceSchema,
} from '../shared';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { InvoicesService } from './invoices.service';
import { StatementsService } from './statements.service';
import { BillingArea } from '../saas/saas.guard';

/** Reading needs `payments.view`; creating, issuing and voiding need `billing.manage`; paying needs `payments.record`. */
@Controller('invoices')
@BillingArea('payments')
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get()
  @RequirePermissions('payments.view')
  list(@Query(new ZodPipe(invoiceListQuerySchema)) q: z.infer<typeof invoiceListQuerySchema>) {
    return this.invoices.list(q);
  }

  @Post()
  @RequirePermissions('billing.manage')
  create(@Body(new ZodPipe(createInvoiceSchema)) body: z.infer<typeof createInvoiceSchema>) {
    return this.invoices.create(body);
  }

  @Get(':id')
  @RequirePermissions('payments.view')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.get(id);
  }

  @Get(':id/document')
  @RequirePermissions('payments.view')
  document(@Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.document(id);
  }

  /** Drafts: period, due date, notes, branch. Issued: due date and notes only. */
  @Patch(':id')
  @RequirePermissions('billing.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateInvoiceSchema)) body: z.infer<typeof updateInvoiceSchema>) {
    return this.invoices.update(id, body);
  }

  @Delete(':id')
  @RequirePermissions('billing.manage')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.remove(id);
  }

  @Post(':id/lines')
  @HttpCode(200)
  @RequirePermissions('billing.manage')
  addLines(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(addInvoiceLinesSchema)) body: z.infer<typeof addInvoiceLinesSchema>) {
    return this.invoices.addLines(id, body.subscriptionIds);
  }

  @Delete(':id/lines/:lineId')
  @RequirePermissions('billing.manage')
  removeLine(@Param('id', ParseUUIDPipe) id: string, @Param('lineId', ParseUUIDPipe) lineId: string) {
    return this.invoices.removeLine(id, lineId);
  }

  @Post(':id/issue')
  @HttpCode(200)
  @RequirePermissions('billing.manage')
  issue(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(issueInvoiceSchema)) body: z.infer<typeof issueInvoiceSchema>) {
    return this.invoices.issue(id, body.dueDate);
  }

  @Post(':id/void')
  @HttpCode(200)
  @RequirePermissions('billing.manage')
  void(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.invoices.void(id, body.reason);
  }

  /** Send an `Idempotency-Key` header so a retried request records the payment once. */
  @Post(':id/payments')
  @RequirePermissions('payments.record')
  pay(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(payInvoiceSchema)) body: z.infer<typeof payInvoiceSchema>,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.invoices.pay(id, body, key);
  }
}

@Controller()
@BillingArea('payments')
export class StatementsController {
  constructor(private readonly statements: StatementsService) {}

  @Get('billing-accounts/:id/statement')
  @RequirePermissions('payments.view')
  account(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(statementQuerySchema)) q: z.infer<typeof statementQuerySchema>) {
    return this.statements.forAccount(id, q);
  }

  @Get('members/:id/statement')
  @RequirePermissions('payments.view')
  member(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(statementQuerySchema)) q: z.infer<typeof statementQuerySchema>) {
    return this.statements.forMember(id, q);
  }
}
