import { HttpStatus, Injectable } from '@nestjs/common';
import type { MessageTemplate } from '@prisma/client';
import type { z } from 'zod';
import {
  builtinBody,
  DEFAULT_TEMPLATES,
  isLanguage,
  longDateIn,
  type Language,
  formatMoney,
  renderTemplate,
  templatePlaceholders,
  TEMPLATE_KEYS,
  TEMPLATE_PLACEHOLDERS,
  unknownPlaceholders,
  type BuiltinTemplateKey,
  type CalendarDate,
  type customTemplateSchema,
  type MessageChannel,
  type MessagePurpose,
  type TemplateKey,
  type TemplatePlaceholder,
  type templatePreviewSchema,
  type updateBuiltinTemplateSchema,
  type updateCustomTemplateSchema,
} from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday } from '../common/request-context';
import { memberBalances, SUBS_FOR_SUMMARY, summarize } from '../members/membership.util';
import { MemberLinksService } from '../portal/member-links.service';
import { config } from '../common/config';

const BUILTIN = TEMPLATE_KEYS.filter((k): k is BuiltinTemplateKey => k !== 'CUSTOM');

/** The template to use: the gym's version of a built-in message, or one of its own. */
export type EffectiveTemplate = {
  /** Custom templates: their id; built-ins: null. */
  id: string | null;
  key: TemplateKey;
  name: string;
  body: string;
  purpose: MessagePurpose;
  isActive: boolean;
  whatsappContentSid: string | null;
  whatsappVariables: TemplatePlaceholder[] | null;
  /** The language of this text. */
  language: Language;
};

/** "30 Nov 2026", "30 Ugushyingo 2026"… */
function longDate(d: CalendarDate | null | undefined, language: Language = 'en'): string {
  return longDateIn(d, language);
}

const lang = (v: string | null | undefined, fallback: Language = 'en'): Language => (isLanguage(v) ? v : fallback);

/** Gym-editable message texts with {{placeholders}}, and filling them in for a member. */
@Injectable()
export class TemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly links: MemberLinksService,
  ) {}

  private effective(key: TemplateKey, row: MessageTemplate | undefined, language: Language = 'en'): EffectiveTemplate {
    const def = key === 'CUSTOM' ? null : DEFAULT_TEMPLATES[key];
    return {
      id: key === 'CUSTOM' ? (row?.id ?? null) : null,
      key,
      name: row?.name ?? def!.name,
      body: row?.body ?? (key === 'CUSTOM' ? '' : builtinBody(key, language, def!.body)),
      language: row ? lang(row.language) : language,
      purpose: row?.purpose ?? def!.purpose,
      isActive: row?.isActive ?? true,
      whatsappContentSid: row?.whatsappContentSid ?? null,
      whatsappVariables: (row?.whatsappVariables as TemplatePlaceholder[] | null) ?? null,
    };
  }

  private present(t: EffectiveTemplate, customized: boolean) {
    const def = t.key === 'CUSTOM' ? null : DEFAULT_TEMPLATES[t.key];
    return {
      ...t,
      description: def?.description ?? null,
      /** Built-ins: the gym changed it (reset brings back defaultBody). */
      isCustomized: customized,
      defaultBody: t.key === 'CUSTOM' ? null : builtinBody(t.key, t.language, def!.body),
      placeholders: templatePlaceholders(t.body),
    };
  }

  /** The gym's default language. */
  async gymLanguage(): Promise<Language> {
    const t = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: currentTenant().id }, select: { defaultLanguage: true } });
    return lang(t.defaultLanguage);
  }

  /** The language a member's messages go out in: theirs, else the gym's. */
  async languageFor(memberId: string): Promise<Language> {
    const m = await this.prisma.db.member.findUnique({ where: { id: memberId }, select: { language: true } });
    return m?.language && isLanguage(m.language) ? m.language : this.gymLanguage();
  }

  /**
   * Built-ins in one language (default: the gym's); a built-in is off when switched off in any
   * language. Custom templates: one entry per name and language.
   */
  async list(language?: Language) {
    const l = language ?? (await this.gymLanguage());
    const rows = await this.prisma.db.messageTemplate.findMany({ orderBy: [{ name: 'asc' }, { language: 'asc' }] });
    const builtins = BUILTIN.map((k) => {
      const mine = rows.filter((r) => r.key === k);
      const row = mine.find((r) => r.language === l);
      const t = this.effective(k, row, l);
      return this.present({ ...t, isActive: mine.every((r) => r.isActive) }, !!row);
    });
    const custom = rows.filter((r) => r.key === 'CUSTOM').map((r) => this.present(this.effective('CUSTOM', r), true));
    return { language: l, builtins, custom };
  }

  /**
   * The template to send in a language, or null when switched off. Built-ins: the gym's text
   * for that language, else GymPin's text in it. Custom: that language's text, else the gym's
   * default language, else any. Throws for an unknown custom template.
   */
  async resolve(key: TemplateKey, name?: string, language?: Language): Promise<EffectiveTemplate | null> {
    const l = language ?? (await this.gymLanguage());
    if (key === 'CUSTOM') {
      const rows = await this.prisma.db.messageTemplate.findMany({ where: { key: 'CUSTOM', name: { equals: name ?? '', mode: 'insensitive' } } });
      if (!rows.length) throw new AppError('TEMPLATE_NOT_FOUND', `No template called "${name}"`, HttpStatus.BAD_REQUEST, { fieldErrors: { templateName: 'Unknown template' } });
      const gym = await this.gymLanguage();
      const row = rows.find((r) => r.language === l) ?? rows.find((r) => r.language === gym) ?? rows.find((r) => r.language === 'en') ?? rows[0];
      const t = this.effective('CUSTOM', row);
      return t.isActive ? t : null;
    }
    const rows = await this.prisma.db.messageTemplate.findMany({ where: { key } });
    if (rows.some((r) => !r.isActive)) return null;
    return this.effective(key, rows.find((r) => r.language === l), l);
  }

  // ---------- Editing ----------

  async updateBuiltin(key: TemplateKey, input: z.infer<typeof updateBuiltinTemplateSchema>) {
    if (key === 'CUSTOM') throw new AppError('VALIDATION_FAILED', 'Use /message-templates/custom/:id for your own templates', 400);
    const def = DEFAULT_TEMPLATES[key];
    const l = input.language;
    // On / off is for the message in every language.
    if (input.isActive !== undefined) await this.prisma.db.messageTemplate.updateMany({ where: { key }, data: { isActive: input.isActive } });
    const existing = await this.prisma.db.messageTemplate.findFirst({ where: { key, language: l } });
    const data = {
      ...(input.body !== undefined ? { body: input.body } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      ...(input.whatsappContentSid !== undefined ? { whatsappContentSid: input.whatsappContentSid } : {}),
      ...(input.whatsappVariables !== undefined ? { whatsappVariables: input.whatsappVariables ?? undefined } : {}),
      updatedById: ctx().userId ?? null,
    };
    if (existing) await this.prisma.db.messageTemplate.update({ where: { id: existing.id }, data });
    else {
      // A new language row keeps the message's on/off state.
      const off = await this.prisma.db.messageTemplate.findFirst({ where: { key, isActive: false } });
      await this.prisma.db.messageTemplate.create({
        data: { tenantId: currentTenant().id, key, name: def.name, body: builtinBody(key, l, def.body), purpose: def.purpose, language: l, ...(off ? { isActive: false } : {}), ...data },
      });
    }
    await this.audit.log({ action: 'template.updated', entityType: 'MessageTemplate', summary: `Changed the "${def.name}" message (${l})`, after: input });
    return this.list(l);
  }

  /** Back to the default text (and no WhatsApp template). */
  /** One language back to GymPin's text (`language`), or every language (switched back on too). */
  async resetBuiltin(key: TemplateKey, language?: Language) {
    if (key === 'CUSTOM') throw new AppError('VALIDATION_FAILED', 'Delete your own templates with /message-templates/custom/:id', 400);
    const { count } = await this.prisma.db.messageTemplate.deleteMany({ where: { key, ...(language ? { language } : {}) } });
    if (count) {
      await this.audit.log({
        action: 'template.reset',
        entityType: 'MessageTemplate',
        summary: `Reset the "${DEFAULT_TEMPLATES[key].name}" message to the default${language ? ` (${language})` : ''}`,
      });
    }
    return this.list(language);
  }

  private async assertName(name: string, language: Language, exceptId?: string) {
    const clash = await this.prisma.db.messageTemplate.findFirst({
      where: { key: 'CUSTOM', language, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    });
    if (clash) throw new AppError('DUPLICATE_TEMPLATE', `A template called "${clash.name}" already exists`, HttpStatus.CONFLICT, { fieldErrors: { name: 'Name already used' } });
  }

  async createCustom(input: z.infer<typeof customTemplateSchema>) {
    await this.assertName(input.name, input.language);
    const row = await this.prisma.db.messageTemplate.create({
      data: {
        tenantId: currentTenant().id,
        key: 'CUSTOM',
        language: input.language,
        name: input.name,
        body: input.body,
        purpose: input.purpose,
        whatsappContentSid: input.whatsappContentSid ?? null,
        whatsappVariables: input.whatsappVariables ?? undefined,
        updatedById: ctx().userId ?? null,
      },
    });
    await this.audit.log({ action: 'template.created', entityType: 'MessageTemplate', entityId: row.id, summary: `Created message template "${row.name}"` });
    return this.present(this.effective('CUSTOM', row), true);
  }

  async updateCustom(id: string, input: z.infer<typeof updateCustomTemplateSchema>) {
    const row = await this.prisma.db.messageTemplate.findUnique({ where: { id } });
    if (!row || row.key !== 'CUSTOM') throw notFound('Template');
    const l = input.language ?? lang(row.language);
    if ((input.name && input.name.toLowerCase() !== row.name.toLowerCase()) || l !== row.language) await this.assertName(input.name ?? row.name, l, id);
    const u = await this.prisma.db.messageTemplate.update({
      where: { id },
      data: { ...input, whatsappVariables: input.whatsappVariables === undefined ? undefined : (input.whatsappVariables ?? []), updatedById: ctx().userId ?? null },
    });
    await this.audit.log({ action: 'template.updated', entityType: 'MessageTemplate', entityId: id, summary: `Changed message template "${u.name}"`, after: input });
    return this.present(this.effective('CUSTOM', u), true);
  }

  async deleteCustom(id: string) {
    const row = await this.prisma.db.messageTemplate.findUnique({ where: { id } });
    if (!row || row.key !== 'CUSTOM') throw notFound('Template');
    await this.prisma.db.messageTemplate.delete({ where: { id } });
    await this.audit.log({ action: 'template.deleted', entityType: 'MessageTemplate', entityId: id, summary: `Deleted message template "${row.name}"` });
    return { ok: true };
  }

  // ---------- Filling in ----------

  /** Placeholder values for a member; `extra` adds payment details for receipts. */
  /**
   * Placeholder values for a member; `extra` adds payment details for receipts. With `forBody`,
   * a real member page link is made only if that text uses {{memberPageLink}} and it is being sent
   * (`send`); previews and dry runs get a stand-in so no unused links are created.
   */
  async valuesFor(
    memberId: string,
    extra: Partial<Record<TemplatePlaceholder, string>> = {},
    opts: { forBody?: string; send?: boolean; language?: Language } = {},
  ): Promise<Partial<Record<TemplatePlaceholder, string>>> {
    const wantsLink = !!opts.forBody && templatePlaceholders(opts.forBody).includes('memberPageLink');
    const memberPageLink = wantsLink ? (opts.send ? (await this.links.create(memberId)).url : `${config.webOrigin}/m/…`) : undefined;
    const tenant = currentTenant();
    const today = gymToday();
    const m = await this.prisma.db.member.findUnique({ where: { id: memberId }, include: { subscriptions: SUBS_FOR_SUMMARY } });
    if (!m) throw notFound('Member');
    const [gym, balances] = await Promise.all([
      this.prisma.system.tenant.findUniqueOrThrow({ where: { id: tenant.id }, select: { name: true, phone: true } }),
      memberBalances(this.prisma.db, tenant.id, [m.id]),
    ]);
    const s = summarize(m.subscriptions, today, tenant.expiringSoonDays);
    const balance = balances.get(m.id) ?? 0;
    const language = opts.language ?? (isLanguage(m.language) ? m.language : await this.gymLanguage());
    return {
      firstName: m.fullName.split(/\s+/)[0],
      fullName: m.fullName,
      memberNumber: m.memberNumber,
      gymName: gym.name,
      gymPhone: gym.phone,
      planName: s.currentPlan ?? '',
      validUntil: longDate(s.validUntil, language),
      daysLeft: s.daysLeft != null ? String(Math.max(0, s.daysLeft)) : '',
      balance: formatMoney(Math.max(0, balance), tenant.currency),
      daysSinceVisit: m.lastVisitAt ? String(Math.floor((Date.now() - m.lastVisitAt.getTime()) / 86_400_000)) : '',
      ...(memberPageLink ? { memberPageLink } : {}),
      ...extra,
    };
  }

  /**
   * What to send on a channel: on WhatsApp with an approved template, its Content SID and
   * variables; otherwise the filled-in text.
   */
  render(t: Pick<EffectiveTemplate, 'body' | 'whatsappContentSid' | 'whatsappVariables'>, values: Partial<Record<TemplatePlaceholder, string>>, channel: MessageChannel) {
    const body = renderTemplate(t.body, values);
    if (channel === 'WHATSAPP' && t.whatsappContentSid) {
      const variables = Object.fromEntries((t.whatsappVariables ?? []).map((p, i) => [String(i + 1), values[p] || '-']));
      return { body, contentSid: t.whatsappContentSid, variables };
    }
    return { body, contentSid: null, variables: null };
  }

  /** Text (or a saved template) filled in for a member, or with sample values when no member is given. */
  async preview(input: z.infer<typeof templatePreviewSchema>) {
    let body = input.body;
    const language = input.language ?? (input.memberId ? await this.languageFor(input.memberId) : await this.gymLanguage());
    if (!body && input.templateKey) {
      const t =
        input.templateKey === 'CUSTOM'
          ? await this.resolve('CUSTOM', input.templateName, language)
          : this.effective(input.templateKey, (await this.prisma.db.messageTemplate.findFirst({ where: { key: input.templateKey, language } })) ?? undefined, language);
      body = t?.body;
    }
    if (!body) throw new AppError('VALIDATION_FAILED', 'Send a text or choose a template', 400, { fieldErrors: { body: 'Required' } });
    const values = input.memberId ? await this.valuesFor(input.memberId, {}, { forBody: body, language }) : await this.sampleValues(language);
    const used = templatePlaceholders(body);
    return {
      text: renderTemplate(body, values),
      /** Known placeholders that are empty for this member (e.g. no plan). */
      empty: used.filter((p) => p in TEMPLATE_PLACEHOLDERS && !values[p as TemplatePlaceholder]),
      /** Not a placeholder we know (typo). */
      unknown: unknownPlaceholders(body),
      length: renderTemplate(body, values).length,
    };
  }

  private async sampleValues(language: Language): Promise<Partial<Record<TemplatePlaceholder, string>>> {
    const tenant = currentTenant();
    const gym = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: tenant.id }, select: { name: true, phone: true } });
    return {
      firstName: 'Aline',
      fullName: 'Aline Uwase',
      memberNumber: 'M00012',
      gymName: gym.name,
      gymPhone: gym.phone,
      planName: 'Monthly',
      validUntil: longDate(gymToday(), language),
      daysLeft: '3',
      balance: formatMoney(10000, tenant.currency),
      amount: formatMoney(30000, tenant.currency),
      receiptNumber: 'R000123',
      daysSinceVisit: '14',
      memberPageLink: `${config.webOrigin}/m/…`,
      reason: 'No payment with this transaction ID',
    };
  }
}
