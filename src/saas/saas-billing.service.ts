import { HttpStatus, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, type SaasInvoice, type SaasPayment, type SaasPlan, type TenantSaasSubscription } from '@prisma/client';
import type { z } from 'zod';
import {
  addDays,
  diffDays,
  PAYMENT_METHOD_LABELS,
  SAAS_AREAS,
  isLanguage,
  type Language,
  periodEndDate,
  todayInTimezone,
  type SaasBillingMode,
  type SaasFeature,
  type SaasFreeAccess,
  type SaasInterval,
  type SaasLimit,
  type SaasStatus,
  type saasChangePlanSchema,
  type saasPlanSchema,
  type saasRecordPaymentSchema,
  type saasReportPaymentSchema,
  type saasSettingsSchema,
  type saasTenantListQuerySchema,
  type updateSaasPlanSchema,
} from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { config } from '../common/config';
import { ctx, currentTenant } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { withLease } from '../common/lease';
import { MailService } from '../mail/mail.service';
import * as emails from '../mail/emails';
import { tenantLanguage } from '../mail/language';
import { pausedAreas, planLimits, SaasService, type SaasSettings } from './saas.service';

const EVERY_MS = 60 * 60_000;
const UPGRADE_DUE_DAYS = 7;

type SubWithPlans = TenantSaasSubscription & { plan: SaasPlan; scheduledPlan: SaasPlan | null; tenant: { id: string; name: string; timezone: string; status: string } };
type InvoiceWithPayments = SaasInvoice & { plan: SaasPlan; payments: SaasPayment[] };

const price = (p: SaasPlan, interval: string) => (interval === 'YEAR' ? p.annualPrice : p.monthlyPrice);
const periodEnd = (start: string, interval: string) => periodEndDate(start, 1, interval === 'YEAR' ? 'YEAR' : 'MONTH');
const monthly = (p: SaasPlan, interval: string) => (interval === 'YEAR' ? p.annualPrice / 12 : p.monthlyPrice);

/**
 * GymPin charging gyms: trial → invoices before each period → paid (ACTIVE) or late (PAST_DUE) →
 * read-only after the grace days (SUSPENDED), with all data kept. Gyms pay GymPin directly and
 * report it; a platform admin confirms. An hourly job moves every gym along.
 */
@Injectable()
export class SaasBillingService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('SaasBilling');
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly saas: SaasService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
  ) {}

  onModuleInit() {
    if (process.env.SAAS_BILLING_ENABLED === 'false') return;
    this.timer = setInterval(() => void this.runAll(), EVERY_MS);
    this.timer.unref();
    setTimeout(() => void this.runAll(), 45_000).unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private get db() {
    return this.prisma.system;
  }

  // ---------- Helpers ----------

  private billingUrl() {
    return `${config.webOrigin}/settings/billing`;
  }

  /** The gym's owners, each with the language to write to them in. */
  private async owners(tenantId: string) {
    const rows = await this.db.staffMembership.findMany({ where: { tenantId, role: 'OWNER', status: 'ACTIVE' }, include: { user: { select: { id: true, email: true, fullName: true, language: true } } } });
    const gym = await tenantLanguage(this.db, tenantId);
    return rows.map((r) => ({ ...r.user, language: isLanguage(r.user.language) ? r.user.language : gym }));
  }

  /** Email the gym's owners once per key (e.g. one "overdue" email per invoice). */
  private async noticeOnce(tenantId: string, key: string, build: (name: string | null, language: Language) => { subject: string; html: string; text: string }, category: string) {
    try {
      await this.db.saasNotice.create({ data: { tenantId, key } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return;
      throw e;
    }
    for (const o of await this.owners(tenantId)) await this.mail.send({ to: { email: o.email, name: o.fullName }, category, ...build(o.fullName, o.language) });
  }

  private async tellOwners(tenantId: string, build: (name: string | null, language: Language) => { subject: string; html: string; text: string }, category: string) {
    for (const o of await this.owners(tenantId)) await this.mail.send({ to: { email: o.email, name: o.fullName }, category, ...build(o.fullName, o.language) });
  }

  private payToLines(st: SaasSettings) {
    const p = st.payTo ?? {};
    return [
      p.momoPayCode && `MTN MoMo Pay: code ${p.momoPayCode}${p.momoPayCodeName ? ` (${p.momoPayCodeName})` : ''}`,
      p.momoNumber && `MTN MoMo: ${p.momoNumber}${p.momoName ? ` (${p.momoName})` : ''}`,
      p.airtelNumber && `Airtel Money: ${p.airtelNumber}${p.airtelName ? ` (${p.airtelName})` : ''}`,
      p.bankAccount && `Bank: ${p.bankName ?? ''} ${p.bankAccount}${p.bankAccountName ? ` (${p.bankAccountName})` : ''}`.trim(),
      p.note,
    ].filter((x): x is string => !!x);
  }

  private async nextNumber(tx: Prisma.TransactionClient, today: string) {
    const [{ n }] = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('saas_invoice_number_seq') AS n`;
    return `GP-${today.slice(0, 4)}-${String(n).padStart(5, '0')}`;
  }

  private async loadSub(tenantId: string): Promise<SubWithPlans> {
    const sub = await this.db.tenantSaasSubscription.findUnique({ where: { tenantId }, include: { plan: true, scheduledPlan: true, tenant: { select: { id: true, name: true, timezone: true, status: true } } } });
    if (!sub) throw new AppError('NO_GYMPIN_PLAN', 'This gym has no GymPin plan yet', HttpStatus.NOT_FOUND);
    return sub;
  }

  /** Creates an invoice, using the gym's credit first; 0 to pay = paid at once. */
  private async createInvoice(
    sub: TenantSaasSubscription,
    tz: string,
    input: { plan: SaasPlan; interval: string; kind: 'RENEWAL' | 'UPGRADE' | 'MANUAL'; description: string; periodStart: string; periodEnd: string; dueOn: string; subtotal: number },
  ) {
    const st = await this.saas.settings();
    const today = todayInTimezone(tz);
    try {
      const inv = await this.db.$transaction(async (tx) => {
        const fresh = await tx.tenantSaasSubscription.findUniqueOrThrow({ where: { id: sub.id } });
        const discountAmount = Math.round((input.subtotal * fresh.discountPercent) / 100);
        const afterDiscount = input.subtotal - discountAmount;
        const creditApplied = Math.min(fresh.creditBalance, afterDiscount);
        const taxable = afterDiscount - creditApplied;
        const vatAmount = Math.round((taxable * st.vatRate) / 100);
        const total = taxable + vatAmount;
        if (creditApplied) await tx.tenantSaasSubscription.update({ where: { id: sub.id }, data: { creditBalance: { decrement: creditApplied } } });
        return tx.saasInvoice.create({
          data: {
            tenantId: sub.tenantId,
            number: await this.nextNumber(tx, today),
            planId: input.plan.id,
            interval: input.interval,
            kind: input.kind,
            description: input.description,
            periodStart: toDbDate(input.periodStart),
            periodEnd: toDbDate(input.periodEnd),
            subtotal: input.subtotal,
            discountAmount,
            creditApplied,
            vatRate: st.vatRate,
            vatAmount,
            total,
            status: total === 0 ? 'PAID' : 'OPEN',
            paidAt: total === 0 ? new Date() : null,
            issuedOn: toDbDate(today),
            dueOn: toDbDate(input.dueOn),
          },
        });
      });
      if (inv.status === 'OPEN') {
        const gym = await this.db.tenant.findUniqueOrThrow({ where: { id: sub.tenantId }, select: { name: true } });
        await this.noticeOnce(
          sub.tenantId,
          `invoice:${inv.id}`,
          (name, language) => emails.saasInvoiceIssued({ name, language, gymName: gym.name, number: inv.number, description: inv.description, total: inv.total, dueOn: fromDbDate(inv.dueOn)!, payToLines: this.payToLines(st), billingUrl: this.billingUrl() }),
          'saas-invoice',
        );
      }
      return inv;
    } catch (e) {
      // Another run created the same renewal at the same moment.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return null;
      throw e;
    }
  }

  /** Voids open renewal invoices nobody paid anything on (e.g. after a plan change); refresh issues new ones. */
  private async voidOpenRenewals(tenantId: string, reason: string) {
    await this.db.saasInvoice.updateMany({ where: { tenantId, kind: 'RENEWAL', status: 'OPEN', amountPaid: 0, payments: { none: { status: { in: ['PENDING', 'CONFIRMED'] } } } }, data: { status: 'VOID', voidReason: reason } });
  }

  // ---------- The lifecycle ----------

  async runAll() {
    if (this.running) return;
    this.running = true;
    try {
      // Nothing moves until GymPin starts charging (admin: billing mode ON). Inside the try: this
      // runs from a timer, and a database error must not stop the server.
      if ((await this.saas.settings()).mode !== 'ON') return;
      await withLease(this.db, 'saas-billing', 30, async () => {
        const subs = await this.db.tenantSaasSubscription.findMany({ where: { tenant: { status: 'ACTIVE' } }, select: { tenantId: true } });
        for (const s of subs) {
          try {
            await this.refresh(s.tenantId);
          } catch (e) {
            this.log.error(`Billing for gym ${s.tenantId} failed: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      });
    } catch (e) {
      this.log.error(`Billing run failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.running = false;
    }
  }

  /** Moves one gym along: roll paid periods, issue the next invoice, set the status, send notices. */
  async refresh(tenantId: string): Promise<SubWithPlans> {
    let sub = await this.loadSub(tenantId);
    const tz = sub.tenant.timezone;
    const today = todayInTimezone(tz);
    const st = await this.saas.settings();
    // Nothing moves (no invoices, no emails, no status changes) unless GymPin is charging.
    if (sub.status === 'CANCELLED' || sub.freeForever || st.mode !== 'ON') return sub;

    let boundary = fromDbDate(sub.currentPeriodEnd) ?? fromDbDate(sub.trialEndsAt);
    if (!boundary) return sub;

    // 1. Start every period that has been paid for.
    for (let i = 0; i < 24 && today > boundary; i++) {
      const paid: SaasInvoice | null = await this.db.saasInvoice.findFirst({ where: { tenantId, kind: 'RENEWAL', status: 'PAID', periodStart: toDbDate(addDays(boundary, 1)) } });
      if (!paid) break;
      const switched = sub.scheduledPlanId && paid.planId === sub.scheduledPlanId;
      sub = await this.db.tenantSaasSubscription.update({
        where: { id: sub.id },
        data: {
          status: 'ACTIVE',
          currentPeriodStart: paid.periodStart,
          currentPeriodEnd: paid.periodEnd,
          planId: paid.planId,
          interval: paid.interval,
          suspendedAt: null,
          ...(switched ? { scheduledPlanId: null, scheduledInterval: null } : {}),
        },
        include: { plan: true, scheduledPlan: true, tenant: { select: { id: true, name: true, timezone: true, status: true } } },
      });
      boundary = fromDbDate(paid.periodEnd)!;
    }

    // 2. Ended on purpose.
    if (sub.cancelAtPeriodEnd && today > boundary) {
      await this.db.tenantSaasSubscription.update({ where: { id: sub.id }, data: { status: 'CANCELLED' } });
      this.saas.invalidate(tenantId);
      return this.loadSub(tenantId);
    }

    const inTrial = !sub.currentPeriodEnd;
    const nextStart = addDays(boundary, 1);

    // 3. The next invoice, a few days before the period (or trial) ends.
    if (!sub.cancelAtPeriodEnd && today >= addDays(boundary, -st.invoiceDaysBefore)) {
      const exists = await this.db.saasInvoice.findFirst({ where: { tenantId, kind: 'RENEWAL', periodStart: toDbDate(nextStart), status: { not: 'VOID' } } });
      if (!exists) {
        const plan = sub.scheduledPlan ?? sub.plan;
        const interval = sub.scheduledInterval ?? sub.interval;
        const end = periodEnd(nextStart, interval);
        await this.createInvoice(sub, tz, {
          plan,
          interval,
          kind: 'RENEWAL',
          description: `GymPin ${plan.name}, ${interval === 'YEAR' ? 'yearly' : 'monthly'} (${nextStart} – ${end})`,
          periodStart: nextStart,
          periodEnd: end,
          dueOn: nextStart,
          subtotal: price(plan, interval),
        });
        // A 0-to-pay invoice (credit) may already cover the next period.
        if (today > boundary) return this.refresh(tenantId);
      }
    }

    // 4. Trial reminders (unless the first period is already paid).
    if (inTrial && today <= boundary) {
      const daysLeft = diffDays(today, boundary) + 1;
      const step = [1, 3, 7].find((t) => daysLeft <= t);
      const prepaid = await this.db.saasInvoice.count({ where: { tenantId, kind: 'RENEWAL', status: 'PAID', periodStart: toDbDate(nextStart) } });
      if (step && !prepaid) {
        await this.noticeOnce(tenantId, `trial:${boundary}:${step}`, (name, language) => emails.saasTrialEnding({ name, language, gymName: sub.tenant.name, planName: sub.plan.name, daysLeft, endsOn: boundary!, billingUrl: this.billingUrl() }), 'saas-trial');
      }
    }

    // 5. Status from what is owed.
    const open = await this.db.saasInvoice.findMany({ where: { tenantId, status: 'OPEN' }, orderBy: { dueOn: 'asc' } });
    const overdue = open.filter((i) => fromDbDate(i.dueOn)! < today);
    const periodOver = today > boundary;
    let status: SaasStatus = inTrial ? 'TRIALING' : 'ACTIVE';
    let late: SaasInvoice | null = null;
    let firstDue: string | null = null;
    if (periodOver || overdue.length) {
      late = overdue[0] ?? open.find((i) => i.kind === 'RENEWAL' && fromDbDate(i.periodStart) === nextStart) ?? open[0] ?? null;
      firstDue = [overdue[0] && fromDbDate(overdue[0].dueOn)!, periodOver ? nextStart : null].filter((x): x is string => !!x).sort()[0];
      status = today > addDays(firstDue, st.graceDays) ? 'SUSPENDED' : 'PAST_DUE';
    }
    // 6. Still unpaid long after the due date: the gym has left. End it (data kept) and cancel the
    //    unpaid invoices, unless they reported a payment we have not checked yet.
    if (status === 'SUSPENDED' && firstDue && st.autoEndAfterDays > 0 && today > addDays(firstDue, st.autoEndAfterDays)) {
      const waiting = await this.db.saasPayment.count({ where: { tenantId, status: 'PENDING' } });
      if (!waiting) {
        const reason = `Ended after ${st.autoEndAfterDays} days unpaid`;
        await this.db.saasInvoice.updateMany({ where: { tenantId, status: 'OPEN', amountPaid: 0 }, data: { status: 'VOID', voidReason: reason } });
        await this.db.tenantSaasSubscription.update({ where: { id: sub.id }, data: { status: 'CANCELLED', cancelAtPeriodEnd: false, scheduledPlanId: null, scheduledInterval: null } });
        this.saas.invalidate(tenantId);
        await this.audit.log({ tenantId, action: 'gympin_plan.ended', entityType: 'Tenant', entityId: tenantId, summary: `GymPin plan ended: ${reason.toLowerCase()} (data kept)` });
        this.log.log(`${sub.tenant.name}: ${sub.status} → CANCELLED (${reason})`);
        await this.noticeOnce(tenantId, `ended:${late?.id ?? firstDue}`, (name, language) => emails.saasEnded({ name, language, gymName: sub.tenant.name, billingUrl: this.billingUrl() }), 'saas-ended');
        return this.loadSub(tenantId);
      }
    }
    if (status !== sub.status) {
      await this.db.tenantSaasSubscription.update({ where: { id: sub.id }, data: { status, suspendedAt: status === 'SUSPENDED' ? new Date() : null } });
      this.saas.invalidate(tenantId);
      this.log.log(`${sub.tenant.name}: ${sub.status} → ${status}`);
    }
    if (late && status === 'PAST_DUE') {
      const readOnlyOn = addDays(fromDbDate(late.dueOn)! < nextStart || !periodOver ? fromDbDate(late.dueOn)! : nextStart, st.graceDays + 1);
      const now = pausedAreas(st, 'PAST_DUE');
      const later = pausedAreas(st, 'SUSPENDED').filter((a) => !now.includes(a));
      await this.noticeOnce(tenantId, `pastdue:${late.id}`, (name, language) => emails.saasPastDue({ name, language, gymName: sub.tenant.name, number: late!.number, total: late!.total - late!.amountPaid, pauseOn: readOnlyOn, pausedNow: now, pauseLater: later, billingUrl: this.billingUrl() }), 'saas-past-due');
    }
    if (late && status === 'SUSPENDED') {
      const paused = pausedAreas(st, 'SUSPENDED');
      await this.noticeOnce(tenantId, `suspended:${late.id}`, (name, language) => emails.saasSuspended({ name, language, gymName: sub.tenant.name, total: late!.total - late!.amountPaid, paused, billingUrl: this.billingUrl() }), 'saas-suspended');
    }
    return this.loadSub(tenantId);
  }

  // ---------- Presenting ----------

  private presentPlan(p: SaasPlan) {
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      description: p.description,
      monthlyPrice: p.monthlyPrice,
      annualPrice: p.annualPrice,
      limits: planLimits(p),
      features: p.features as SaasFeature[],
      isPublic: p.isPublic,
      status: p.status as 'ACTIVE' | 'ARCHIVED',
      sortOrder: p.sortOrder,
    };
  }

  private presentPayment(p: SaasPayment) {
    return {
      id: p.id,
      amount: p.amount,
      method: p.method,
      reference: p.reference,
      payerPhone: p.payerPhone,
      paidAt: p.paidAt,
      note: p.note,
      status: p.status as 'PENDING' | 'CONFIRMED' | 'REJECTED',
      rejectReason: p.rejectReason,
      createdAt: p.createdAt,
    };
  }

  private presentInvoice(i: InvoiceWithPayments, today: string) {
    const due = Math.max(0, i.total - i.amountPaid);
    return {
      id: i.id,
      number: i.number,
      kind: i.kind as 'RENEWAL' | 'UPGRADE' | 'MANUAL',
      description: i.description,
      plan: { code: i.plan.code, name: i.plan.name },
      interval: i.interval as SaasInterval,
      periodStart: fromDbDate(i.periodStart)!,
      periodEnd: fromDbDate(i.periodEnd)!,
      subtotal: i.subtotal,
      /** The gym's lasting discount. */
      discountAmount: i.discountAmount,
      creditApplied: i.creditApplied,
      vatRate: Number(i.vatRate),
      vatAmount: i.vatAmount,
      total: i.total,
      amountPaid: i.amountPaid,
      /** Still to pay. */
      amountDue: i.status === 'OPEN' ? due : 0,
      status: i.status as 'OPEN' | 'PAID' | 'VOID',
      issuedOn: fromDbDate(i.issuedOn)!,
      dueOn: fromDbDate(i.dueOn)!,
      overdue: i.status === 'OPEN' && fromDbDate(i.dueOn)! < today,
      paidAt: i.paidAt,
      voidReason: i.voidReason,
      payments: i.payments.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).map((p) => this.presentPayment(p)),
    };
  }

  private async overviewFor(tenantId: string) {
    const sub = await this.loadSub(tenantId);
    const tz = sub.tenant.timezone;
    const today = todayInTimezone(tz);
    const st = await this.saas.settings();
    const [usage, invoices] = await Promise.all([
      this.saas.usage(tenantId, tz),
      this.db.saasInvoice.findMany({ where: { tenantId, status: { not: 'VOID' } }, include: { plan: true, payments: true }, orderBy: { createdAt: 'desc' }, take: 12 }),
    ]);
    const trialEndsAt = fromDbDate(sub.trialEndsAt);
    const limits = planLimits(sub.plan);
    const periodEndOn = fromDbDate(sub.currentPeriodEnd) ?? trialEndsAt;
    const freeAccess: SaasFreeAccess | null = st.mode !== 'ON' ? 'EARLY_ACCESS' : sub.freeForever ? 'FOUNDING_GYM' : null;
    const charging = !freeAccess;
    return {
      /** OFF / PREVIEW: nothing is charged or limited yet. */
      billing: st.mode,
      /** Set when this gym pays nothing (early access for everyone, or a founding gym). */
      freeAccess,
      discountPercent: sub.discountPercent,
      status: (charging ? sub.status : 'ACTIVE') as SaasStatus,
      /** Areas paused now (not paid). */
      paused: charging ? pausedAreas(st, sub.status as SaasStatus) : [],
      readOnly: charging && pausedAreas(st, sub.status as SaasStatus).length === SAAS_AREAS.length,
      /** What pauses if an invoice stays unpaid after the grace days (to warn early). */
      pausedIfUnpaid: charging ? pausedAreas(st, 'SUSPENDED') : [],
      /** Overdue / unpaid gyms: the subscription ends on this day if still unpaid (null = no end date). */
      endsIfUnpaidOn: (() => {
        if (!charging || (sub.status !== 'PAST_DUE' && sub.status !== 'SUSPENDED') || st.autoEndAfterDays <= 0) return null;
        const firstDue = invoices.filter((i) => i.status === 'OPEN').map((i) => fromDbDate(i.dueOn)!).sort()[0];
        return firstDue ? addDays(firstDue, st.autoEndAfterDays + 1) : null;
      })(),
      plan: this.presentPlan(sub.plan),
      interval: sub.interval as SaasInterval,
      trialEndsAt,
      /** Including today; null when not trialing. */
      trialDaysLeft: charging && sub.status === 'TRIALING' && trialEndsAt ? Math.max(0, diffDays(today, trialEndsAt) + 1) : null,
      currentPeriodStart: fromDbDate(sub.currentPeriodStart),
      currentPeriodEnd: fromDbDate(sub.currentPeriodEnd),
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      /** A downgrade or interval change waiting for the end of the period. */
      scheduledChange: sub.scheduledPlan ? { plan: { code: sub.scheduledPlan.code, name: sub.scheduledPlan.name }, interval: (sub.scheduledInterval ?? sub.interval) as SaasInterval, from: periodEndOn ? addDays(periodEndOn, 1) : null } : null,
      creditBalance: sub.creditBalance,
      usage,
      limits,
      /** Limits already passed (e.g. after a downgrade): adding more is blocked. */
      overLimits: (Object.keys(limits) as SaasLimit[]).filter((k) => limits[k] != null && usage[k] > limits[k]!),
      invoices: invoices.map((i) => this.presentInvoice(i, today)),
      amountDue: charging ? invoices.filter((i) => i.status === 'OPEN').reduce((s, i) => s + Math.max(0, i.total - i.amountPaid), 0) : 0,
      payTo: st.payTo,
      vatRate: st.vatRate,
      graceDays: st.graceDays,
    };
  }

  // ---------- Gym side ----------

  /** GET /saas: 404 BILLING_OFF while GymPin billing is OFF. */
  async overview() {
    if ((await this.saas.settings()).mode === 'OFF') throw new AppError('BILLING_OFF', 'GymPin is free during early access', HttpStatus.NOT_FOUND);
    return this.overviewFor(currentTenant().id);
  }

  /** Changing plan / paying only while GymPin is charging this gym. */
  private async assertCharging(tenantId: string) {
    const st = await this.saas.settings();
    const sub = await this.db.tenantSaasSubscription.findUnique({ where: { tenantId }, select: { freeForever: true } });
    if (st.mode !== 'ON') throw new AppError('BILLING_NOT_ACTIVE', 'GymPin is free during early access — nothing to choose or pay yet', HttpStatus.CONFLICT);
    if (sub?.freeForever) throw new AppError('BILLING_NOT_ACTIVE', 'Your gym uses GymPin for free as a founding gym', HttpStatus.CONFLICT);
  }

  /** GET /saas/plans and GET /public/saas-plans: empty while billing is OFF (no pricing shown). */
  async publicPlans() {
    if ((await this.saas.settings()).mode === 'OFF') return [];
    const rows = await this.db.saasPlan.findMany({ where: { status: 'ACTIVE', isPublic: true }, orderBy: [{ sortOrder: 'asc' }, { monthlyPrice: 'asc' }] });
    return rows.map((p) => this.presentPlan(p));
  }

  async invoice(id: string) {
    const tenantId = currentTenant().id;
    const inv = await this.db.saasInvoice.findFirst({ where: { id, tenantId }, include: { plan: true, payments: true } });
    if (!inv) throw notFound('Invoice');
    const tenant = await this.db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true, address: true, phone: true, email: true, timezone: true } });
    const st = await this.saas.settings();
    return { ...this.presentInvoice(inv, todayInTimezone(tenant.timezone)), billedTo: { name: tenant.name, address: tenant.address, phone: tenant.phone, email: tenant.email }, payTo: st.payTo };
  }

  private assertOwner() {
    if (ctx().role !== 'OWNER') throw new AppError('OWNER_ONLY', 'Only the gym owner can change the GymPin plan', HttpStatus.FORBIDDEN);
  }

  /** Would the gym fit in this plan? */
  private overLimits(plan: SaasPlan, usage: Record<SaasLimit, number>) {
    const limits = planLimits(plan);
    return (Object.keys(limits) as SaasLimit[]).filter((k) => k !== 'messages' && limits[k] != null && usage[k] > limits[k]!).map((k) => ({ limit: k, used: usage[k], max: limits[k]! }));
  }

  /** POST /saas/change-plan */
  async changePlan(input: z.infer<typeof saasChangePlanSchema>) {
    this.assertOwner();
    const tenant = currentTenant();
    await this.assertCharging(tenant.id);
    const sub = await this.loadSub(tenant.id);
    const plan = await this.db.saasPlan.findUnique({ where: { id: input.planId } });
    if (!plan || plan.status !== 'ACTIVE' || (!plan.isPublic && plan.id !== sub.planId)) throw new AppError('PLAN_NOT_AVAILABLE', 'This plan is not available', HttpStatus.BAD_REQUEST);
    if (plan.id === sub.planId && input.interval === sub.interval && !sub.scheduledPlanId && sub.status !== 'CANCELLED') throw new AppError('NO_CHANGE', 'You are already on this plan', HttpStatus.CONFLICT);
    const over = this.overLimits(plan, await this.saas.usage(tenant.id, tenant.timezone));
    if (over.length) {
      const words = over.map((o) => `${o.used} ${o.limit} (max ${o.max})`).join(', ');
      throw new AppError('OVER_PLAN_LIMITS', `You use more than ${plan.name} allows: ${words}. Remove some first, or pick a bigger plan.`, HttpStatus.CONFLICT, { over });
    }
    const today = todayInTimezone(tenant.timezone);
    const from = { plan: sub.plan.name, interval: sub.interval };
    let effective: 'NOW' | 'PERIOD_END' = 'NOW';

    if (sub.status === 'CANCELLED') {
      // Start again from today with an invoice due today (usual grace days apply).
      await this.db.tenantSaasSubscription.update({ where: { id: sub.id }, data: { planId: plan.id, interval: input.interval, cancelAtPeriodEnd: false, scheduledPlanId: null, scheduledInterval: null, currentPeriodStart: null, currentPeriodEnd: toDbDate(addDays(today, -1)), status: 'PAST_DUE' } });
      await this.voidOpenRenewals(tenant.id, 'Plan changed');
    } else if (!sub.currentPeriodEnd) {
      // Trial: switch now, nothing to pay until the trial ends.
      await this.db.tenantSaasSubscription.update({ where: { id: sub.id }, data: { planId: plan.id, interval: input.interval, scheduledPlanId: null, scheduledInterval: null } });
      await this.voidOpenRenewals(tenant.id, 'Plan changed during the trial');
    } else {
      const start = fromDbDate(sub.currentPeriodStart)!;
      const end = fromDbDate(sub.currentPeriodEnd)!;
      const upgrade = input.interval === sub.interval && monthly(plan, input.interval) > monthly(sub.plan, sub.interval);
      if (upgrade) {
        const remaining = Math.max(0, diffDays(today, end) + 1);
        const length = diffDays(start, end) + 1;
        const amount = Math.round(((price(plan, input.interval) - price(sub.plan, sub.interval)) * remaining) / length);
        await this.db.tenantSaasSubscription.update({ where: { id: sub.id }, data: { planId: plan.id, scheduledPlanId: null, scheduledInterval: null } });
        await this.voidOpenRenewals(tenant.id, 'Plan changed');
        if (amount > 0) {
          await this.createInvoice(sub, tenant.timezone, { plan, interval: input.interval, kind: 'UPGRADE', description: `Upgrade to GymPin ${plan.name} for the rest of the period (${today} – ${end})`, periodStart: today, periodEnd: end, dueOn: addDays(today, UPGRADE_DUE_DAYS), subtotal: amount });
        }
      } else {
        effective = 'PERIOD_END';
        const same = plan.id === sub.planId && input.interval === sub.interval;
        await this.db.tenantSaasSubscription.update({ where: { id: sub.id }, data: same ? { scheduledPlanId: null, scheduledInterval: null } : { scheduledPlanId: plan.id, scheduledInterval: input.interval } });
        await this.voidOpenRenewals(tenant.id, 'Plan changed');
      }
    }
    await this.audit.log({ action: 'gympin_plan.changed', entityType: 'Tenant', entityId: tenant.id, summary: `GymPin plan: ${from.plan} (${from.interval}) → ${plan.name} (${input.interval})${effective === 'PERIOD_END' ? ' from the next period' : ''}` });
    this.saas.invalidate(tenant.id);
    await this.refresh(tenant.id);
    return { effective, ...(await this.overviewFor(tenant.id)) };
  }

  /** POST /saas/cancel: stop at the end of the period (or trial). */
  async cancel() {
    this.assertOwner();
    const tenant = currentTenant();
    await this.assertCharging(tenant.id);
    const sub = await this.loadSub(tenant.id);
    if (sub.status === 'CANCELLED') throw new AppError('ALREADY_CANCELLED', 'The GymPin plan has already ended', HttpStatus.CONFLICT);
    await this.db.tenantSaasSubscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: true, scheduledPlanId: null, scheduledInterval: null } });
    await this.voidOpenRenewals(tenant.id, 'Cancelled by the gym');
    await this.audit.log({ action: 'gympin_plan.cancelled', entityType: 'Tenant', entityId: tenant.id, summary: 'Cancelled the GymPin plan at the end of the period' });
    this.saas.invalidate(tenant.id);
    return this.overviewFor(tenant.id);
  }

  /** POST /saas/resume: undo a cancellation that has not taken effect yet. */
  async resume() {
    this.assertOwner();
    const tenant = currentTenant();
    await this.assertCharging(tenant.id);
    const sub = await this.loadSub(tenant.id);
    if (sub.status === 'CANCELLED') throw new AppError('ALREADY_CANCELLED', 'The plan has ended — choose a plan to start again', HttpStatus.CONFLICT);
    if (!sub.cancelAtPeriodEnd) throw new AppError('NOT_CANCELLED', 'The plan is not cancelled', HttpStatus.CONFLICT);
    await this.db.tenantSaasSubscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: false } });
    await this.audit.log({ action: 'gympin_plan.resumed', entityType: 'Tenant', entityId: tenant.id, summary: 'Kept the GymPin plan (cancellation undone)' });
    await this.refresh(tenant.id);
    return this.overviewFor(tenant.id);
  }

  /** POST /saas/invoices/:id/payments: "we paid" for a platform admin to confirm. */
  async reportPayment(invoiceId: string, input: z.infer<typeof saasReportPaymentSchema>) {
    const tenant = currentTenant();
    await this.assertCharging(tenant.id);
    const inv = await this.db.saasInvoice.findFirst({ where: { id: invoiceId, tenantId: tenant.id } });
    if (!inv) throw notFound('Invoice');
    if (inv.status !== 'OPEN') throw new AppError('INVOICE_NOT_OPEN', `This invoice is ${inv.status === 'PAID' ? 'already paid' : 'void'}`, HttpStatus.CONFLICT);
    const paidAt = new Date(input.paidAt);
    if (paidAt.getTime() > Date.now() + 5 * 60_000) throw new AppError('VALIDATION_FAILED', 'That time is in the future', 400, { fieldErrors: { paidAt: 'In the future' } });
    const waiting = await this.db.saasPayment.count({ where: { invoiceId, status: 'PENDING' } });
    if (waiting >= 3) throw new AppError('TOO_MANY_PENDING', 'You already reported payments that are waiting for confirmation', HttpStatus.CONFLICT);
    let row: SaasPayment;
    try {
      row = await this.db.saasPayment.create({
        data: { tenantId: tenant.id, invoiceId, amount: input.amount, method: input.method, reference: input.reference, payerPhone: input.payerPhone, paidAt, note: input.note, status: 'PENDING', reportedById: ctx().userId ?? null },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new AppError('DUPLICATE_REFERENCE', 'This transaction ID was already reported', HttpStatus.CONFLICT, { fieldErrors: { reference: 'Already reported' } });
      }
      throw e;
    }
    await this.audit.log({ action: 'gympin_payment.reported', entityType: 'Tenant', entityId: tenant.id, summary: `Reported paying GymPin ${input.amount} by ${input.method} for invoice ${inv.number}` });
    const admins = await this.db.user.findMany({ where: { isPlatformAdmin: true, status: 'ACTIVE' }, select: { email: true, fullName: true } });
    for (const a of admins) {
      await this.mail.send({
        to: { email: a.email, name: a.fullName },
        category: 'saas-payment-reported',
        ...emails.saasPaymentReported({ gymName: tenant.name, amount: input.amount, method: PAYMENT_METHOD_LABELS[input.method], reference: input.reference, payerPhone: input.payerPhone, number: inv.number, adminUrl: `${config.webOrigin}/admin/billing` }),
      });
    }
    return this.presentPayment(row);
  }

  // ---------- Platform admin ----------

  async adminPlans() {
    const rows = await this.db.saasPlan.findMany({ orderBy: [{ sortOrder: 'asc' }, { monthlyPrice: 'asc' }], include: { _count: { select: { subscriptions: true } } } });
    return rows.map((p) => ({ ...this.presentPlan(p), gyms: p._count.subscriptions }));
  }

  async createPlan(input: z.infer<typeof saasPlanSchema>) {
    try {
      const p = await this.db.saasPlan.create({ data: input });
      await this.audit.log({ tenantId: null, action: 'gympin_plan.plan_created', entityType: 'SaasPlan', entityId: p.id, summary: `Created GymPin plan ${p.name}`, after: input });
      return this.presentPlan(p);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new AppError('DUPLICATE_CODE', 'A plan with this code exists', HttpStatus.CONFLICT, { fieldErrors: { code: 'Already used' } });
      throw e;
    }
  }

  async updatePlan(id: string, input: z.infer<typeof updateSaasPlanSchema>) {
    const before = await this.db.saasPlan.findUnique({ where: { id } });
    if (!before) throw notFound('Plan');
    const p = await this.db.saasPlan.update({ where: { id }, data: input });
    await this.audit.log({ tenantId: null, action: 'gympin_plan.plan_updated', entityType: 'SaasPlan', entityId: id, summary: `Updated GymPin plan ${p.name}`, before, after: input });
    // Limits and features apply right away; prices from the next invoice.
    this.saas.invalidate();
    return this.presentPlan(p);
  }

  async settings() {
    return this.saas.settings();
  }

  async saveSettings(input: z.infer<typeof saasSettingsSchema>) {
    if (input.trialPlanCode && !(await this.db.saasPlan.findUnique({ where: { code: input.trialPlanCode } }))) {
      throw new AppError('VALIDATION_FAILED', 'No plan with this code', 400, { fieldErrors: { trialPlanCode: 'Unknown plan' } });
    }
    const value = await this.saas.saveSettings(input as Partial<SaasSettings>);
    await this.audit.log({ tenantId: null, action: 'gympin_billing.settings_updated', entityType: 'PlatformSetting', entityId: null, summary: 'Updated GymPin billing settings', after: input });
    return value;
  }

  async adminTenants(q: z.infer<typeof saasTenantListQuerySchema>) {
    const subs = await this.db.tenantSaasSubscription.findMany({
      where: { ...(q.status === 'all' ? {} : { status: q.status }), ...(q.q ? { tenant: { name: { contains: q.q, mode: 'insensitive' } } } : {}) },
      include: { plan: true, tenant: { select: { id: true, name: true, status: true, timezone: true, staff: { where: { role: 'OWNER' }, take: 1, include: { user: { select: { fullName: true, email: true } } } }, _count: { select: { members: { where: { archivedAt: null } } } } } } },
      orderBy: { updatedAt: 'desc' },
    });
    const ids = subs.map((s) => s.tenantId);
    const [open, pending] = await Promise.all([
      this.db.saasInvoice.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, status: 'OPEN' }, _sum: { total: true, amountPaid: true }, _min: { dueOn: true } }),
      this.db.saasPayment.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, status: 'PENDING' }, _count: { _all: true } }),
    ]);
    const openBy = new Map(open.map((o) => [o.tenantId, o]));
    const pendingBy = new Map(pending.map((p) => [p.tenantId, p._count._all]));
    return subs.map((s) => {
      const o = openBy.get(s.tenantId);
      return {
        tenantId: s.tenantId,
        gymName: s.tenant.name,
        gymStatus: s.tenant.status,
        owner: s.tenant.staff.at(0)?.user ?? null,
        status: s.status as SaasStatus,
        plan: { code: s.plan.code, name: s.plan.name },
        interval: s.interval as SaasInterval,
        trialEndsAt: fromDbDate(s.trialEndsAt),
        currentPeriodEnd: fromDbDate(s.currentPeriodEnd),
        cancelAtPeriodEnd: s.cancelAtPeriodEnd,
        members: s.tenant._count.members,
        amountDue: o ? (o._sum.total ?? 0) - (o._sum.amountPaid ?? 0) : 0,
        oldestDueOn: o?._min.dueOn ? fromDbDate(o._min.dueOn) : null,
        pendingPayments: pendingBy.get(s.tenantId) ?? 0,
        creditBalance: s.creditBalance,
        freeForever: s.freeForever,
        discountPercent: s.discountPercent,
        dealNote: s.dealNote,
      };
    });
  }

  async adminTenant(tenantId: string) {
    const all = await this.db.saasInvoice.findMany({ where: { tenantId }, include: { plan: true, payments: true }, orderBy: { createdAt: 'desc' } });
    const tz = (await this.loadSub(tenantId)).tenant.timezone;
    const today = todayInTimezone(tz);
    const tenant = await this.db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { id: true, name: true, email: true, phone: true } });
    const overview = await this.overviewFor(tenantId);
    // Credit that "Remove credit" can still take back: unused, plus what open invoices used.
    const removableCredit = overview.creditBalance + all.filter((i) => i.status === 'OPEN').reduce((s, i) => s + i.creditApplied, 0);
    return { gym: tenant, ...overview, removableCredit, invoices: all.map((i) => this.presentInvoice(i, today)) };
  }

  async pendingPayments() {
    const rows = await this.db.saasPayment.findMany({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, include: { invoice: { select: { id: true, number: true, total: true, amountPaid: true } }, tenant: { select: { id: true, name: true } } } });
    return rows.map((p) => ({ ...this.presentPayment(p), gym: p.tenant, invoice: { id: p.invoice.id, number: p.invoice.number, amountDue: Math.max(0, p.invoice.total - p.invoice.amountPaid) } }));
  }

  /** Adds money to an invoice; paid in full → PAID (extra becomes credit) and the gym moves on. */
  private async applyPayment(paymentId: string) {
    const p = await this.db.saasPayment.findUniqueOrThrow({ where: { id: paymentId }, include: { invoice: true } });
    const inv = await this.db.$transaction(async (tx) => {
      const i = await tx.saasInvoice.update({ where: { id: p.invoiceId }, data: { amountPaid: { increment: p.amount } } });
      // Anything above the invoice total (overpaid, or a late report on a paid invoice) becomes credit.
      const before = i.amountPaid - p.amount;
      const extra = Math.max(0, i.amountPaid - Math.max(i.total, before));
      if (extra > 0) await tx.tenantSaasSubscription.update({ where: { tenantId: i.tenantId }, data: { creditBalance: { increment: extra } } });
      if (i.amountPaid >= i.total && i.status === 'OPEN') return tx.saasInvoice.update({ where: { id: i.id }, data: { status: 'PAID', paidAt: new Date() } });
      return i;
    });
    this.saas.invalidate(inv.tenantId);
    await this.refresh(inv.tenantId);
    const gym = await this.db.tenant.findUniqueOrThrow({ where: { id: inv.tenantId }, select: { name: true } });
    await this.tellOwners(inv.tenantId, (name, language) => emails.saasPaymentConfirmed({ name, language, gymName: gym.name, amount: p.amount, number: inv.number, paidInFull: inv.status === 'PAID', billingUrl: this.billingUrl() }), 'saas-payment-confirmed');
  }

  async confirmPayment(id: string) {
    const taken = await this.db.saasPayment.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'CONFIRMED', decidedById: ctx().userId ?? null, decidedAt: new Date() } });
    if (!taken.count) throw new AppError('PAYMENT_DECIDED', 'This payment was already handled (or does not exist)', HttpStatus.CONFLICT);
    const p = await this.db.saasPayment.findUniqueOrThrow({ where: { id } });
    await this.audit.log({ tenantId: p.tenantId, action: 'gympin_payment.confirmed', entityType: 'Tenant', entityId: p.tenantId, summary: `GymPin confirmed a payment of ${p.amount}` });
    await this.applyPayment(id);
    return this.adminTenant(p.tenantId);
  }

  async rejectPayment(id: string, reason: string) {
    const taken = await this.db.saasPayment.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'REJECTED', rejectReason: reason, decidedById: ctx().userId ?? null, decidedAt: new Date() } });
    if (!taken.count) throw new AppError('PAYMENT_DECIDED', 'This payment was already handled (or does not exist)', HttpStatus.CONFLICT);
    const p = await this.db.saasPayment.findUniqueOrThrow({ where: { id }, include: { tenant: { select: { name: true } } } });
    await this.audit.log({ tenantId: p.tenantId, action: 'gympin_payment.rejected', entityType: 'Tenant', entityId: p.tenantId, summary: `GymPin did not confirm a payment of ${p.amount}`, reason });
    await this.tellOwners(p.tenantId, (name, language) => emails.saasPaymentRejected({ name, language, gymName: p.tenant.name, amount: p.amount, reason, billingUrl: this.billingUrl() }), 'saas-payment-rejected');
    return this.adminTenant(p.tenantId);
  }

  /** A payment the platform admin saw arrive (no report from the gym needed). */
  async recordPayment(invoiceId: string, input: z.infer<typeof saasRecordPaymentSchema>) {
    const inv = await this.db.saasInvoice.findUnique({ where: { id: invoiceId } });
    if (!inv) throw notFound('Invoice');
    if (inv.status !== 'OPEN') throw new AppError('INVOICE_NOT_OPEN', 'This invoice is not open', HttpStatus.CONFLICT);
    let row: SaasPayment;
    try {
      row = await this.db.saasPayment.create({
        data: { tenantId: inv.tenantId, invoiceId, amount: input.amount, method: input.method, reference: input.reference, paidAt: input.paidAt ? new Date(input.paidAt) : new Date(), note: input.note, status: 'CONFIRMED', decidedById: ctx().userId ?? null, decidedAt: new Date() },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new AppError('DUPLICATE_REFERENCE', 'This transaction ID is already recorded', HttpStatus.CONFLICT);
      throw e;
    }
    await this.audit.log({ tenantId: inv.tenantId, action: 'gympin_payment.recorded', entityType: 'Tenant', entityId: inv.tenantId, summary: `GymPin recorded a payment of ${input.amount} for invoice ${inv.number}` });
    await this.applyPayment(row.id);
    return this.adminTenant(inv.tenantId);
  }

  async voidInvoice(id: string, reason: string) {
    const inv = await this.db.saasInvoice.findUnique({ where: { id }, include: { payments: { where: { status: { in: ['PENDING', 'CONFIRMED'] } } } } });
    if (!inv) throw notFound('Invoice');
    if (inv.status !== 'OPEN' || inv.payments.length) throw new AppError('CANNOT_VOID', 'Only an open invoice with no payments can be voided', HttpStatus.CONFLICT);
    await this.db.$transaction(async (tx) => {
      await tx.saasInvoice.update({ where: { id }, data: { status: 'VOID', voidReason: reason } });
      // Credit used on it goes back.
      if (inv.creditApplied) await tx.tenantSaasSubscription.update({ where: { tenantId: inv.tenantId }, data: { creditBalance: { increment: inv.creditApplied } } });
    });
    await this.audit.log({ tenantId: inv.tenantId, action: 'gympin_invoice.voided', entityType: 'Tenant', entityId: inv.tenantId, summary: `Voided GymPin invoice ${inv.number}`, reason });
    await this.refresh(inv.tenantId);
    return this.adminTenant(inv.tenantId);
  }

  async addCredit(tenantId: string, amount: number, reason: string) {
    await this.loadSub(tenantId);
    await this.db.tenantSaasSubscription.update({ where: { tenantId }, data: { creditBalance: { increment: amount } } });
    await this.audit.log({ tenantId, action: 'gympin_billing.credit_added', entityType: 'Tenant', entityId: tenantId, summary: `GymPin added a credit of ${amount}`, reason });
    return this.adminTenant(tenantId);
  }

  /**
   * Takes back credit (e.g. added by mistake): first the unused balance, then credit already used
   * on invoices that are still open (they go back up to the full amount). Paid invoices are not
   * touched, so the most that can be removed is removableCredit.
   */
  async removeCredit(tenantId: string, amount: number, reason: string) {
    await this.loadSub(tenantId);
    const changed = await this.db.$transaction(async (tx) => {
      const sub = await tx.tenantSaasSubscription.findUniqueOrThrow({ where: { tenantId } });
      const open = await tx.saasInvoice.findMany({ where: { tenantId, status: 'OPEN', creditApplied: { gt: 0 } }, orderBy: { createdAt: 'desc' } });
      const max = sub.creditBalance + open.reduce((s, i) => s + i.creditApplied, 0);
      if (amount > max) {
        throw new AppError('CREDIT_TOO_HIGH', `At most ${max} can be removed (credit already used on paid invoices stays)`, HttpStatus.CONFLICT, { max, fieldErrors: { amount: `At most ${max}` } });
      }
      const fromBalance = Math.min(sub.creditBalance, amount);
      if (fromBalance) await tx.tenantSaasSubscription.update({ where: { tenantId }, data: { creditBalance: { decrement: fromBalance } } });
      let left = amount - fromBalance;
      const reopened: string[] = [];
      for (const inv of open) {
        if (!left) break;
        const take = Math.min(inv.creditApplied, left);
        left -= take;
        const creditApplied = inv.creditApplied - take;
        const taxable = inv.subtotal - inv.discountAmount - creditApplied;
        const vatAmount = Math.round((taxable * Number(inv.vatRate)) / 100);
        await tx.saasInvoice.update({ where: { id: inv.id }, data: { creditApplied, vatAmount, total: taxable + vatAmount } });
        reopened.push(`${inv.number} (+${take})`);
      }
      return { fromBalance, reopened };
    });
    await this.audit.log({
      tenantId,
      action: 'gympin_billing.credit_removed',
      entityType: 'Tenant',
      entityId: tenantId,
      summary: `GymPin removed a credit of ${amount}${changed.reopened.length ? ` (taken back from open invoices: ${changed.reopened.join(', ')})` : ''}`,
      reason,
    });
    return this.adminTenant(tenantId);
  }

  async extendTrial(tenantId: string, days: number, reason: string) {
    const sub = await this.loadSub(tenantId);
    if (sub.currentPeriodEnd || !sub.trialEndsAt) throw new AppError('NOT_TRIALING', 'Only a trial can be extended — add a credit instead', HttpStatus.CONFLICT);
    const today = todayInTimezone(sub.tenant.timezone);
    const end = addDays(maxOf(fromDbDate(sub.trialEndsAt)!, addDays(today, -1)), days);
    await this.db.tenantSaasSubscription.update({ where: { id: sub.id }, data: { trialEndsAt: toDbDate(end), status: 'TRIALING', suspendedAt: null, cancelAtPeriodEnd: false } });
    await this.voidOpenRenewals(tenantId, 'Trial extended');
    await this.audit.log({ tenantId, action: 'gympin_billing.trial_extended', entityType: 'Tenant', entityId: tenantId, summary: `GymPin extended the trial to ${end}`, reason });
    this.saas.invalidate(tenantId);
    await this.refresh(tenantId);
    return this.adminTenant(tenantId);
  }

  /** Platform admin moves a gym to a plan right away (no proration, no limit check). */
  async adminChangePlan(tenantId: string, planId: string, interval: SaasInterval, reason: string) {
    const sub = await this.loadSub(tenantId);
    const plan = await this.db.saasPlan.findUnique({ where: { id: planId } });
    if (!plan) throw notFound('Plan');
    await this.db.tenantSaasSubscription.update({ where: { id: sub.id }, data: { planId, interval, scheduledPlanId: null, scheduledInterval: null } });
    await this.voidOpenRenewals(tenantId, 'Plan changed by GymPin');
    await this.audit.log({ tenantId, action: 'gympin_plan.changed', entityType: 'Tenant', entityId: tenantId, summary: `GymPin moved the gym to ${plan.name} (${interval})`, reason });
    this.saas.invalidate(tenantId);
    await this.refresh(tenantId);
    return this.adminTenant(tenantId);
  }

  // ---------- Billing mode & founding gyms ----------

  /**
   * PUT /admin/saas/mode. Turning ON starts a fresh trial for every gym (free-forever ones excepted)
   * from today, voids anything left from before, and emails the owners.
   */
  async setMode(mode: SaasBillingMode, trialDays: number | undefined, announce: boolean) {
    const before = (await this.saas.settings()).mode;
    const st = await this.saas.saveSettings({ mode });
    let gymsStarted = 0;
    if (mode === 'ON' && before !== 'ON') {
      const days = trialDays ?? st.trialDays;
      const subs = await this.db.tenantSaasSubscription.findMany({ where: { freeForever: false, tenant: { status: 'ACTIVE' } }, include: { tenant: { select: { name: true, timezone: true } } } });
      for (const s of subs) {
        const today = todayInTimezone(s.tenant.timezone);
        const ends = addDays(today, Math.max(0, days - 1));
        await this.db.saasInvoice.updateMany({ where: { tenantId: s.tenantId, status: 'OPEN', amountPaid: 0 }, data: { status: 'VOID', voidReason: 'GymPin billing started' } });
        await this.db.tenantSaasSubscription.update({
          where: { id: s.id },
          data: { status: 'TRIALING', trialEndsAt: toDbDate(ends), currentPeriodStart: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, scheduledPlanId: null, scheduledInterval: null, suspendedAt: null },
        });
        gymsStarted++;
        if (announce) {
          await this.noticeOnce(s.tenantId, `billing-start:${today}`, (name, language) => emails.saasBillingStarting({ name, language, gymName: s.tenant.name, trialEndsOn: ends, days, billingUrl: this.billingUrl() }), 'saas-billing-start');
        }
      }
    }
    this.saas.invalidate();
    await this.audit.log({ tenantId: null, action: 'gympin_billing.mode_changed', entityType: 'PlatformSetting', entityId: null, summary: `GymPin billing: ${before} → ${mode}${gymsStarted ? ` (${gymsStarted} gyms start a ${trialDays ?? st.trialDays}-day trial)` : ''}` });
    return { mode, previous: before, gymsStarted };
  }

  /** POST /admin/saas/tenants/:id/deal: founding gym (free forever) and/or lasting discount. */
  async setDeal(tenantId: string, input: { freeForever: boolean; discountPercent: number; note?: string | null }) {
    const sub = await this.loadSub(tenantId);
    const st = await this.saas.settings();
    const today = todayInTimezone(sub.tenant.timezone);
    await this.db.tenantSaasSubscription.update({
      where: { id: sub.id },
      data: {
        freeForever: input.freeForever,
        discountPercent: input.discountPercent,
        dealNote: input.note ?? null,
        ...(input.freeForever
          ? { status: 'ACTIVE', suspendedAt: null, cancelAtPeriodEnd: false }
          : sub.freeForever
            ? // Back to paying: a fresh trial first, never a surprise invoice.
              { status: 'TRIALING', trialEndsAt: toDbDate(addDays(today, Math.max(0, st.trialDays - 1))), currentPeriodStart: null, currentPeriodEnd: null, suspendedAt: null }
            : {}),
      },
    });
    if (input.freeForever) await this.voidOpenRenewals(tenantId, 'Founding gym: free forever');
    await this.audit.log({
      tenantId,
      action: 'gympin_billing.deal_changed',
      entityType: 'Tenant',
      entityId: tenantId,
      summary: input.freeForever ? 'GymPin: founding gym, free forever' : `GymPin: ${input.discountPercent}% lasting discount${sub.freeForever ? ' (no longer free forever)' : ''}`,
      reason: input.note ?? null,
    });
    this.saas.invalidate(tenantId);
    return this.adminTenant(tenantId);
  }
}

function maxOf(a: string, b: string) {
  return a >= b ? a : b;
}
