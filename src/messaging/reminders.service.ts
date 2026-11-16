import { HttpStatus, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { ReminderRule } from '@prisma/client';
import type { z } from 'zod';
import {
  isLanguage,
  type Language,
  DEFAULT_TEMPLATES,
  diffDays,
  formatMoney,
  TRIGGER_TEMPLATE,
  type CalendarDate,
  type MessageChannel,
  type ReminderTrigger,
  type reminderRuleSchema,
  type TemplateKey,
  type TemplatePlaceholder,
  type updateReminderRuleSchema,
} from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { config } from '../common/config';
import { ctx, currentTenant, gymToday, runAsTenant } from '../common/request-context';
import { withLease } from '../common/lease';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { zonedDayStart } from '../common/tz';
import { memberBalances, SUBS_FOR_SUMMARY, summarize } from '../members/membership.util';
import { MessagingService, RetryLater } from './messaging.service';
import { ruleChannel } from './providers';
import { TemplatesService, type EffectiveTemplate } from './templates.service';
import { CLAIM_PAYMENT_NOTE } from '../portal/claim-note';
import { SaasService } from '../saas/saas.service';

const EVERY_MS = 15 * 60_000;
/** Receipts and welcomes look back this far (and never before the rule existed). */
const EVENT_LOOKBACK_MS = 2 * 86_400_000;
const PREVIEW_LIMIT = 50;
const EVENT_TRIGGERS: ReminderTrigger[] = ['RECEIPT', 'WELCOME'];
/** At most one of these per member per day, in this order (receipts, welcomes, birthdays are exempt). */
const NUDGES: ReminderTrigger[] = ['EXPIRING', 'EXPIRED', 'BALANCE_DUE', 'INACTIVE'];
const RUN_ORDER: ReminderTrigger[] = ['RECEIPT', 'WELCOME', 'BIRTHDAY', ...NUDGES];

const STARTER: { trigger: ReminderTrigger; days: number }[] = [
  { trigger: 'EXPIRING', days: 7 },
  { trigger: 'EXPIRING', days: 1 },
  { trigger: 'EXPIRED', days: 1 },
  { trigger: 'BALANCE_DUE', days: 7 },
  { trigger: 'INACTIVE', days: 14 },
  { trigger: 'RECEIPT', days: 0 },
  { trigger: 'WELCOME', days: 0 },
];

type Candidate = { memberId: string; fullName: string; memberNumber: string; language: string | null; occasion: string; extra?: Partial<Record<TemplatePlaceholder, string>> };
type RuleResult = {
  ruleId: string;
  trigger: ReminderTrigger;
  days: number;
  /** Why the rule did nothing this time, if so. */
  note: string | null;
  candidates: number;
  sent: number;
  failed: number;
  skipped: number;
  alreadySent: number;
  retryLater: number;
  /** Already got another reminder today (one per member per day); goes out on a later day. */
  waiting: number;
  preview: { member: { id: string; fullName: string; memberNumber: string }; channel: MessageChannel | null; text: string }[];
};

function localHour(timezone: string) {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
}

/**
 * Automatic reminders. Rules say when (trigger + days) and how (channel, template). A run finds
 * the members each rule applies to today and sends once per occasion — the idempotency key is
 * rule + member + occasion (the membership end date, the payment, the year for birthdays…), so
 * running again never repeats a message. Time-based rules wait for the gym's send hour.
 */
@Injectable()
export class RemindersService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(RemindersService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly messaging: MessagingService,
    private readonly templates: TemplatesService,
    private readonly saas: SaasService,
  ) {}

  // ---------- Background runs ----------

  onModuleInit() {
    if (!config.remindersEnabled) return;
    this.timer = setInterval(() => void this.runAllGyms(), EVERY_MS);
    this.timer.unref();
    // First run shortly after start.
    setTimeout(() => void this.runAllGyms(), 60_000).unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Every active gym with active rules. A database lock keeps two servers from running at once. */
  async runAllGyms() {
    if (this.running) return;
    this.running = true;
    try {
      await withLease(this.prisma.system, 'reminders', 30, async () => {
        const gyms = await this.prisma.system.tenant.findMany({
          where: { status: 'ACTIVE', reminderRules: { some: { isActive: true } } },
          select: { id: true, name: true, currency: true, timezone: true, renewalMode: true, expiringSoonDays: true },
        });
        for (const g of gyms) {
          // Not in the gym's GymPin plan, or the gym is read-only.
          const plan = await this.saas.state(g.id);
          if (plan && (plan.paused.includes('messaging') || !plan.features.includes('reminders'))) continue;
          try {
            const res = await runAsTenant(g, () => this.run({ dryRun: false, respectHour: true }));
            const sent = res.rules.reduce((t, r) => t + r.sent, 0);
            if (sent) this.log.log(`Reminders for ${g.name}: ${sent} sent`);
          } catch (e) {
            this.log.error(`Reminders for ${g.name} failed: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      });
    } catch (e) {
      this.log.error(`Reminder run failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.running = false;
    }
  }

  // ---------- Rules ----------

  private present(r: ReminderRule) {
    const key = (r.templateKey as TemplateKey | null) ?? TRIGGER_TEMPLATE[r.trigger];
    return {
      id: r.id,
      trigger: r.trigger,
      days: r.days,
      channel: ruleChannel(r.channel),
      smsFallback: r.smsFallback,
      templateKey: r.templateKey as TemplateKey | null,
      templateName: r.templateName,
      /** The template actually used (the trigger's built-in one when templateKey is null). */
      usesTemplate: key === 'CUSTOM' ? (r.templateName ?? '') : DEFAULT_TEMPLATES[key].name,
      sendHour: r.sendHour,
      isActive: r.isActive,
      /** Sent right after the event (receipts, welcomes) instead of at the send hour. */
      immediate: EVENT_TRIGGERS.includes(r.trigger),
      lastRunOn: fromDbDate(r.lastRunOn),
      lastSent: r.lastSent,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  async list() {
    const rows = await this.prisma.db.reminderRule.findMany();
    const order = ['EXPIRING', 'EXPIRED', 'BALANCE_DUE', 'INACTIVE', 'BIRTHDAY', 'RECEIPT', 'WELCOME'];
    return rows.sort((a, b) => order.indexOf(a.trigger) - order.indexOf(b.trigger) || b.days - a.days).map((r) => this.present(r));
  }

  private async assertTemplate(key: TemplateKey | null | undefined, name: string | null | undefined) {
    if (key === 'CUSTOM') await this.templates.resolve('CUSTOM', name ?? '').catch(() => {
      throw new AppError('TEMPLATE_NOT_FOUND', `No template called "${name}"`, HttpStatus.BAD_REQUEST, { fieldErrors: { templateName: 'Unknown template' } });
    });
  }

  private assertUnique = async (trigger: ReminderTrigger, days: number, channel: MessageChannel, exceptId?: string) => {
    const clash = await this.prisma.db.reminderRule.findFirst({ where: { trigger, days, channel, ...(exceptId ? { id: { not: exceptId } } : {}) } });
    if (clash) throw new AppError('DUPLICATE_RULE', 'The same reminder already exists', HttpStatus.CONFLICT);
  };

  async create(input: z.infer<typeof reminderRuleSchema>) {
    await this.assertTemplate(input.templateKey, input.templateName);
    const days = EVENT_TRIGGERS.includes(input.trigger) || input.trigger === 'BIRTHDAY' ? 0 : input.days;
    await this.assertUnique(input.trigger, days, input.channel);
    const r = await this.prisma.db.reminderRule.create({
      data: { tenantId: currentTenant().id, ...input, days, templateKey: input.templateKey ?? null, templateName: input.templateName ?? null, createdById: ctx().userId ?? null },
    });
    await this.audit.log({ action: 'reminder.rule_created', entityType: 'ReminderRule', entityId: r.id, summary: `Added reminder ${r.trigger}${days ? ` (${days} days)` : ''} on ${r.channel}` });
    return this.present(r);
  }

  async update(id: string, input: z.infer<typeof updateReminderRuleSchema>) {
    const r = await this.prisma.db.reminderRule.findUnique({ where: { id } });
    if (!r) throw notFound('Reminder');
    await this.assertTemplate(input.templateKey === undefined ? (r.templateKey as TemplateKey | null) : input.templateKey, input.templateName === undefined ? r.templateName : input.templateName);
    const days = EVENT_TRIGGERS.includes(r.trigger) || r.trigger === 'BIRTHDAY' ? 0 : (input.days ?? r.days);
    if ((r.trigger === 'BALANCE_DUE' || r.trigger === 'INACTIVE') && days < 1) {
      throw new AppError('VALIDATION_FAILED', 'At least 1 day', 400, { fieldErrors: { days: 'At least 1 day' } });
    }
    if (days !== r.days || (input.channel && input.channel !== r.channel))
      await this.assertUnique(r.trigger, days, input.channel ?? ruleChannel(r.channel), id);
    const u = await this.prisma.db.reminderRule.update({ where: { id }, data: { ...input, days } });
    await this.audit.log({ action: 'reminder.rule_updated', entityType: 'ReminderRule', entityId: id, summary: `Changed reminder ${u.trigger}`, after: input });
    return this.present(u);
  }

  async remove(id: string) {
    const r = await this.prisma.db.reminderRule.findUnique({ where: { id } });
    if (!r) throw notFound('Reminder');
    await this.prisma.db.reminderRule.delete({ where: { id } });
    await this.audit.log({ action: 'reminder.rule_deleted', entityType: 'ReminderRule', entityId: id, summary: `Removed reminder ${r.trigger}` });
    return { ok: true };
  }

  /** The recommended set (only while the gym has no rules). */
  async starterSet(channel: MessageChannel) {
    if (await this.prisma.db.reminderRule.count()) throw new AppError('RULES_EXIST', 'Recommended reminders can only be added before you create your own', HttpStatus.CONFLICT);
    await this.prisma.db.reminderRule.createMany({
      data: STARTER.map((s) => ({ tenantId: currentTenant().id, trigger: s.trigger, days: s.days, channel, createdById: ctx().userId ?? null })),
    });
    await this.audit.log({ action: 'reminder.starter_set', entityType: 'ReminderRule', summary: `Added the recommended reminders (${channel})` });
    return this.list();
  }

  // ---------- Who gets what ----------

  /** Members a run looks at, loaded once per run (never shared between runs or gyms). */
  private loadMembers() {
    return this.prisma.db.member.findMany({
      where: { archivedAt: null, mergedIntoId: null },
      select: { id: true, fullName: true, memberNumber: true, language: true, dateOfBirth: true, lastVisitAt: true, createdAt: true, registrationSource: true, subscriptions: SUBS_FOR_SUMMARY },
    });
  }

  private async candidates(rule: ReminderRule, today: CalendarDate, members: () => ReturnType<RemindersService['loadMembers']>): Promise<Candidate[]> {
    const tenant = currentTenant();
    const ref = (m: { id: string; fullName: string; memberNumber: string; language: string | null }) => ({ memberId: m.id, fullName: m.fullName, memberNumber: m.memberNumber, language: m.language });
    switch (rule.trigger) {
      case 'EXPIRING':
      case 'EXPIRED':
      case 'INACTIVE': {
        const out: Candidate[] = [];
        for (const m of await members()) {
          const s = summarize(m.subscriptions, today, tenant.expiringSoonDays);
          const covered = s.status === 'ACTIVE' || s.status === 'EXPIRING_SOON';
          if (rule.trigger === 'EXPIRING' && covered && s.daysLeft === rule.days && s.validUntil) {
            out.push({ ...ref(m), occasion: s.validUntil });
          } else if (rule.trigger === 'EXPIRED' && s.status === 'EXPIRED' && s.validUntil && diffDays(s.validUntil, today) === rule.days) {
            out.push({ ...ref(m), occasion: s.validUntil });
          } else if (rule.trigger === 'INACTIVE' && covered) {
            if (m.lastVisitAt) {
              const days = Math.floor((Date.now() - m.lastVisitAt.getTime()) / 86_400_000);
              if (days >= rule.days) out.push({ ...ref(m), occasion: `visit-${m.lastVisitAt.toISOString().slice(0, 10)}`, extra: { daysSinceVisit: String(days) } });
            } else {
              // Never came: count from the start of what covers them now.
              const current = m.subscriptions.find((x) => x.id === s.currentSubscriptionId);
              const start = current ? fromDbDate(current.startDate) : null;
              if (start && diffDays(start, today) >= rule.days) out.push({ ...ref(m), occasion: `never-${current!.id}`, extra: { daysSinceVisit: String(diffDays(start, today)) } });
            }
          }
        }
        return out;
      }
      case 'BIRTHDAY': {
        const md = today.slice(5);
        const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
        const year = Number(today.slice(0, 4));
        return (await members())
          .filter((m) => {
            const dob = fromDbDate(m.dateOfBirth);
            if (!dob) return false;
            const d = dob.slice(5);
            return d === md || (d === '02-29' && md === '02-28' && !leap(year));
          })
          .map((m) => ({ ...ref(m), occasion: `birthday-${year}` }));
      }
      case 'BALANCE_DUE': {
        const balances = await memberBalances(this.prisma.db, tenant.id);
        const bucket = Math.floor(Date.parse(`${today}T00:00:00Z`) / 86_400_000 / rule.days);
        return (await members())
          .filter((m) => (balances.get(m.id) ?? 0) > 0)
          .map((m) => ({ ...ref(m), occasion: `owing-${bucket}`, extra: { balance: formatMoney(balances.get(m.id)!, tenant.currency) } }));
      }
      case 'RECEIPT': {
        const since = new Date(Math.max(Date.now() - EVENT_LOOKBACK_MS, rule.createdAt.getTime()));
        const pays = await this.prisma.db.payment.findMany({
          where: {
            status: 'COMPLETED',
            memberId: { not: null },
            createdAt: { gte: since },
            paidAt: { gte: new Date(Date.now() - EVENT_LOOKBACK_MS) },
            member: { archivedAt: null },
            // Confirmed member-page payments already got "payment confirmed".
            NOT: { notes: { startsWith: CLAIM_PAYMENT_NOTE } },
          },
          include: { member: { select: { id: true, fullName: true, memberNumber: true, language: true } } },
        });
        return pays.map((p) => ({ ...ref(p.member!), occasion: `payment-${p.id}`, extra: { amount: formatMoney(p.amount, p.currency), receiptNumber: p.receiptNumber } }));
      }
      case 'WELCOME': {
        const since = new Date(Math.max(Date.now() - EVENT_LOOKBACK_MS, rule.createdAt.getTime()));
        const fresh = await this.prisma.db.member.findMany({
          where: { createdAt: { gte: since }, archivedAt: null, mergedIntoId: null, registrationSource: { not: 'IMPORT' } },
          select: { id: true, fullName: true, memberNumber: true, language: true },
        });
        return fresh.map((m) => ({ ...ref(m), occasion: 'welcome' }));
      }
    }
  }

  // ---------- Running ----------

  /**
   * Runs the gym's rules now. respectHour (background runs) waits for each rule's send hour;
   * "run now" ignores it. dryRun lists who would get what (first 50 per rule) without sending.
   */
  async run(opts: { dryRun: boolean; ruleId?: string; respectHour?: boolean }) {
    const tenant = currentTenant();
    const today = gymToday();
    const hour = localHour(tenant.timezone);
    let loaded: ReturnType<RemindersService['loadMembers']> | null = null;
    const members = () => (loaded ??= this.loadMembers());
    const rules = (await this.prisma.db.reminderRule.findMany({ where: { isActive: true, ...(opts.ruleId ? { id: opts.ruleId } : {}) } })).sort(
      // Fewer days before the end is more urgent: EXPIRING 1 before EXPIRING 7.
      (a, b) => RUN_ORDER.indexOf(a.trigger) - RUN_ORDER.indexOf(b.trigger) || (a.trigger === 'EXPIRING' ? a.days - b.days : b.days - a.days),
    );
    if (opts.ruleId && !rules.length) throw notFound('Active reminder');
    // Members who already got a nudge today (earlier runs, or earlier rules in this run).
    const nudgedToday = new Set(
      (
        await this.prisma.db.outboundMessage.findMany({
          where: {
            createdAt: { gte: zonedDayStart(today, tenant.timezone) },
            kind: { in: NUDGES.map((t) => `reminder.${t.toLowerCase()}`) },
            status: { not: 'SKIPPED' },
            memberId: { not: null },
          },
          select: { memberId: true },
        })
      ).map((m) => m.memberId!),
    );
    const results: RuleResult[] = [];
    for (const rule of rules) {
      const r: RuleResult = { ruleId: rule.id, trigger: rule.trigger, days: rule.days, note: null, candidates: 0, sent: 0, failed: 0, skipped: 0, alreadySent: 0, retryLater: 0, waiting: 0, preview: [] };
      const nudge = NUDGES.includes(rule.trigger);
      results.push(r);
      const immediate = EVENT_TRIGGERS.includes(rule.trigger);
      if (opts.respectHour && !immediate && hour < rule.sendHour) {
        r.note = `Waits until ${String(rule.sendHour).padStart(2, '0')}:00`;
        continue;
      }
      const key = (rule.templateKey as TemplateKey | null) ?? TRIGGER_TEMPLATE[rule.trigger];
      const template = await this.templates.resolve(key, rule.templateName ?? undefined).catch(() => null);
      if (!template) {
        r.note = 'The template is switched off or missing';
        continue;
      }
      const list = await this.candidates(rule, today, members);
      r.candidates = list.length;
      // The same message in each member's language (gym's default when they have none).
      const byLanguage = new Map<Language, EffectiveTemplate>();
      const gymLanguage = await this.templates.gymLanguage();
      const templateIn = async (memberLanguage: string | null) => {
        const l = isLanguage(memberLanguage) ? memberLanguage : gymLanguage;
        if (!byLanguage.has(l)) byLanguage.set(l, (await this.templates.resolve(key, rule.templateName ?? undefined, l).catch(() => null)) ?? template);
        return { language: l, tpl: byLanguage.get(l)! };
      };
      for (const c of list) {
        const idem = `r:${rule.id}:${c.memberId}:${c.occasion}`;
        const seen = await this.prisma.db.outboundMessage.findUnique({ where: { tenantId_idempotencyKey: { tenantId: tenant.id, idempotencyKey: idem } }, select: { id: true } });
        if (seen) {
          r.alreadySent++;
          continue;
        }
        // One nudge a day: this one waits (nothing recorded, so it goes out on a later day).
        if (nudge && nudgedToday.has(c.memberId)) {
          r.waiting++;
          continue;
        }
        const channel = await this.messaging.pickChannel(c.memberId, template.purpose, ruleChannel(rule.channel), rule.smsFallback);
        if (opts.dryRun) {
          if (nudge && channel) nudgedToday.add(c.memberId);
          if (r.preview.length < PREVIEW_LIMIT) {
            const { language, tpl } = await templateIn(c.language);
            const values = await this.templates.valuesFor(c.memberId, c.extra, { forBody: tpl.body, language });
            r.preview.push({
              member: { id: c.memberId, fullName: c.fullName, memberNumber: c.memberNumber },
              channel,
              text: this.templates.render(tpl, values, channel ?? ruleChannel(rule.channel)).body,
            });
          }
          continue;
        }
        try {
          const { language, tpl } = await templateIn(c.language);
          const values = await this.templates.valuesFor(c.memberId, c.extra, { forBody: tpl.body, send: true, language });
          const content = this.templates.render(tpl, values, channel ?? ruleChannel(rule.channel));
          const { message } = await this.messaging.sendToMemberInternal(
            c.memberId,
            { channel: channel ?? ruleChannel(rule.channel), purpose: tpl.purpose, ...content },
            { kind: `reminder.${rule.trigger.toLowerCase()}`, idempotencyKey: idem, retryLater: true },
          );
          if (message.status === 'SKIPPED') r.skipped++;
          else if (message.status === 'FAILED') r.failed++;
          else {
            r.sent++;
            if (nudge) nudgedToday.add(c.memberId);
          }
        } catch (e) {
          if (e instanceof RetryLater) {
            r.retryLater++;
            if (e.code === 'DAILY_LIMIT') break;
          } else {
            r.failed++;
            this.log.warn(`Reminder ${rule.id} to ${c.memberId} failed: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      }
      if (!opts.dryRun) {
        // Sent today, over all of today's runs.
        const sameDay = fromDbDate(rule.lastRunOn) === today;
        await this.prisma.db.reminderRule.update({ where: { id: rule.id }, data: { lastRunOn: toDbDate(today), lastSent: (sameDay ? rule.lastSent : 0) + r.sent } });
      }
    }
    return { dryRun: opts.dryRun, ranAt: new Date(), today, rules: results };
  }
}

