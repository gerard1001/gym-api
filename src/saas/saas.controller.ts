import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import {
  reasonSchema,
  saasAdminChangePlanSchema,
  saasChangePlanSchema,
  saasCreditSchema,
  saasDealSchema,
  saasModeSchema,
  saasExtendTrialSchema,
  saasPlanSchema,
  saasRecordPaymentSchema,
  saasReportPaymentSchema,
  saasSettingsSchema,
  saasTenantListQuerySchema,
  updateSaasPlanSchema,
} from '../shared';
import { PlatformAdminOnly, Public, RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { SaasBillingService } from './saas-billing.service';

/** The gym's own GymPin plan and invoices. Changing plan / cancelling: owner only. */
@Controller('saas')
export class SaasController {
  constructor(private readonly billing: SaasBillingService) {}

  @Get()
  @RequirePermissions('settings.manage')
  overview() {
    return this.billing.overview();
  }

  @Get('plans')
  plans() {
    return this.billing.publicPlans();
  }

  @Post('change-plan')
  @HttpCode(200)
  @RequirePermissions('settings.manage')
  changePlan(@Body(new ZodPipe(saasChangePlanSchema)) body: z.infer<typeof saasChangePlanSchema>) {
    return this.billing.changePlan(body);
  }

  @Post('cancel')
  @HttpCode(200)
  @RequirePermissions('settings.manage')
  cancel() {
    return this.billing.cancel();
  }

  @Post('resume')
  @HttpCode(200)
  @RequirePermissions('settings.manage')
  resume() {
    return this.billing.resume();
  }

  @Get('invoices/:id')
  @RequirePermissions('settings.manage')
  invoice(@Param('id', ParseUUIDPipe) id: string) {
    return this.billing.invoice(id);
  }

  @Post('invoices/:id/payments')
  @RequirePermissions('settings.manage')
  reportPayment(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(saasReportPaymentSchema)) body: z.infer<typeof saasReportPaymentSchema>) {
    return this.billing.reportPayment(id, body);
  }
}

/** Pricing page. */
@Controller('public/saas-plans')
export class PublicSaasPlansController {
  constructor(private readonly billing: SaasBillingService) {}

  @Get()
  @Public()
  list() {
    return this.billing.publicPlans();
  }
}

/** Platform admins: plans, settings, every gym's billing, confirming payments. */
@Controller('admin/saas')
@PlatformAdminOnly()
export class AdminSaasController {
  constructor(private readonly billing: SaasBillingService) {}

  @Get('plans')
  plans() {
    return this.billing.adminPlans();
  }

  @Post('plans')
  createPlan(@Body(new ZodPipe(saasPlanSchema)) body: z.infer<typeof saasPlanSchema>) {
    return this.billing.createPlan(body);
  }

  @Patch('plans/:id')
  updatePlan(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateSaasPlanSchema)) body: z.infer<typeof updateSaasPlanSchema>) {
    return this.billing.updatePlan(id, body);
  }

  @Get('settings')
  settings() {
    return this.billing.settings();
  }

  @Put('settings')
  saveSettings(@Body(new ZodPipe(saasSettingsSchema)) body: z.infer<typeof saasSettingsSchema>) {
    return this.billing.saveSettings(body);
  }

  /** OFF / PREVIEW / ON. Turning ON gives every gym a fresh trial and emails the owners. */
  @Put('mode')
  setMode(@Body(new ZodPipe(saasModeSchema)) body: z.infer<typeof saasModeSchema>) {
    return this.billing.setMode(body.mode, body.trialDays, body.announce);
  }

  @Get('tenants')
  tenants(@Query(new ZodPipe(saasTenantListQuerySchema)) q: z.infer<typeof saasTenantListQuerySchema>) {
    return this.billing.adminTenants(q);
  }

  @Get('tenants/:id')
  tenant(@Param('id', ParseUUIDPipe) id: string) {
    return this.billing.adminTenant(id);
  }

  @Post('tenants/:id/credit')
  @HttpCode(200)
  credit(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(saasCreditSchema)) body: z.infer<typeof saasCreditSchema>) {
    return this.billing.addCredit(id, body.amount, body.reason);
  }

  /** Founding gym (free forever) and/or a lasting discount. */
  @Post('tenants/:id/deal')
  @HttpCode(200)
  deal(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(saasDealSchema)) body: z.infer<typeof saasDealSchema>) {
    return this.billing.setDeal(id, body);
  }

  /** Take back credit given by mistake (unused first, then from open invoices). */
  @Post('tenants/:id/credit/remove')
  @HttpCode(200)
  removeCredit(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(saasCreditSchema)) body: z.infer<typeof saasCreditSchema>) {
    return this.billing.removeCredit(id, body.amount, body.reason);
  }

  @Post('tenants/:id/extend-trial')
  @HttpCode(200)
  extendTrial(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(saasExtendTrialSchema)) body: z.infer<typeof saasExtendTrialSchema>) {
    return this.billing.extendTrial(id, body.days, body.reason);
  }

  @Post('tenants/:id/change-plan')
  @HttpCode(200)
  changePlan(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(saasAdminChangePlanSchema)) body: z.infer<typeof saasAdminChangePlanSchema>) {
    return this.billing.adminChangePlan(id, body.planId, body.interval, body.reason);
  }

  @Post('tenants/:id/refresh')
  @HttpCode(200)
  async refresh(@Param('id', ParseUUIDPipe) id: string) {
    await this.billing.refresh(id);
    return this.billing.adminTenant(id);
  }

  @Get('payments')
  pending() {
    return this.billing.pendingPayments();
  }

  @Post('payments/:id/confirm')
  @HttpCode(200)
  confirm(@Param('id', ParseUUIDPipe) id: string) {
    return this.billing.confirmPayment(id);
  }

  @Post('payments/:id/reject')
  @HttpCode(200)
  reject(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.billing.rejectPayment(id, body.reason);
  }

  @Post('invoices/:id/payments')
  recordPayment(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(saasRecordPaymentSchema)) body: z.infer<typeof saasRecordPaymentSchema>) {
    return this.billing.recordPayment(id, body);
  }

  @Post('invoices/:id/void')
  @HttpCode(200)
  voidInvoice(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.billing.voidInvoice(id, body.reason);
  }

  /** Run the billing job now (it also runs every hour). */
  @Post('run')
  @HttpCode(200)
  async run() {
    await this.billing.runAll();
    return { ok: true };
  }
}
