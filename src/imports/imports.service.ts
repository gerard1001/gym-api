import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma, type ImportJob, type ImportRow, type MembershipPlan, type PlanPriceOption } from '@prisma/client';
import type { z } from 'zod';
import {
  normalizePhone,
  periodEndDate,
  toMinorUnits,
  type CalendarDate,
  type DurationUnit,
  type ImportField,
  type ImportRowStatus,
  type importMappingSchema,
  type importRowsQuerySchema,
  type importRowUpdateSchema,
  type PaymentMethod,
} from '../shared';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday } from '../common/request-context';
import { toDbDate } from '../common/db-dates';
import { zonedDateTime } from '../common/tz';
import { toCsv } from '../common/csv';
import { PaymentsService } from '../payments/payments.service';
import { guessMapping, parseAmountText, parseDate, parseGender, parseMethod, readSheet, SheetError, type DateOrder } from './import-parse';
import { SaasService } from '../saas/saas.service';

type Options = z.infer<typeof importMappingSchema>;
type Mapping = Options['mapping'];

/** How a sheet plan name is resolved (decided at mapping, used at import). */
type PlanResolution =
  | { kind: 'EXISTING'; planId: string; planName: string; price: number; durationValue: number | null; durationUnit: DurationUnit | null }
  | { kind: 'CREATE'; planName: string; price: number | null; durationValue: number; durationUnit: DurationUnit }
  | { kind: 'IMPORTED'; planName: string };

/** A row after reading and checking: what will be created. */
export type NormalizedRow = {
  fullName: string;
  phone: string;
  email: string | null;
  gender: 'FEMALE' | 'MALE' | 'OTHER' | null;
  dateOfBirth: CalendarDate | null;
  address: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  registrationDate: CalendarDate;
  branchId: string | null;
  notes: string | null;
  membership: { planKey: string; planName: string; startDate: CalendarDate; endDate: CalendarDate; price: number } | null;
  payment: { amount: number; method: PaymentMethod; methodOther: string | null; paidOn: CalendarDate; reference: string | null } | null;
};

const IMPORTED_PLAN = 'Imported membership';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class ImportsService {
  private readonly log = new Logger(ImportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly payments: PaymentsService,
    private readonly saas: SaasService,
  ) {}

  // ---------- Template ----------

  template(): string {
    const header = [
      'Full name', 'Phone', 'Email', 'Gender', 'Date of birth', 'Address', 'Emergency contact', 'Emergency phone',
      'Registration date', 'Branch', 'Notes', 'Plan', 'Start date', 'End date', 'Price', 'Amount paid', 'Payment method', 'Payment date', 'Reference',
    ];
    const example = [
      'Aline Uwase', '0788123456', 'aline@example.com', 'F', '14/02/1995', 'Kimihurura', 'Eric Uwase', '0788654321',
      '01/03/2025', '', '', 'Monthly', '01/11/2026', '30/11/2026', '30000', '30000', 'MoMo', '01/11/2026', 'MP2611011234',
    ];
    return toCsv([header, example]);
  }

  // ---------- Upload ----------

  async upload(file: Express.Multer.File | undefined) {
    if (!file) throw new AppError('VALIDATION_FAILED', 'Choose a file to upload', 400, { fieldErrors: { file: 'Required' } });
    let sheet;
    try {
      sheet = await readSheet(file.buffer, file.originalname);
    } catch (e) {
      if (e instanceof SheetError) throw new AppError('BAD_FILE', e.message, 400, { fieldErrors: { file: e.message } });
      throw e;
    }
    if (!sheet.rows.length) throw new AppError('BAD_FILE', 'The file has a header row but no members under it', 400, { fieldErrors: { file: 'No rows' } });
    const tenant = currentTenant();
    const job = await this.prisma.db.$transaction(
      async (tx) => {
        const j = await tx.importJob.create({
          data: { tenantId: tenant.id, createdById: ctx().userId ?? null, fileName: file.originalname.slice(0, 255), headers: sheet.headers, totalRows: sheet.rows.length },
        });
        for (let i = 0; i < sheet.rows.length; i += 1000) {
          await tx.importRow.createMany({
            data: sheet.rows.slice(i, i + 1000).map((r) => ({ tenantId: tenant.id, jobId: j.id, rowNumber: r.rowNumber, raw: r.raw })),
          });
        }
        await this.audit.log({ action: 'import.uploaded', entityType: 'ImportJob', entityId: j.id, summary: `Uploaded "${j.fileName}" (${sheet.rows.length} rows)` }, tx);
        return j;
      },
      { timeout: 60_000 },
    );
    return {
      ...(await this.get(job.id)),
      /** Our guess of which column is which; send it (edited) to PUT …/mapping. */
      suggestedMapping: guessMapping(sheet.headers),
      sample: sheet.rows.slice(0, 5).map((r) => ({ rowNumber: r.rowNumber, raw: r.raw })),
    };
  }

  // ---------- Jobs ----------

  private async loadJob(id: string) {
    const job = await this.prisma.db.importJob.findUnique({ where: { id } });
    if (!job) throw notFound('Import');
    return job;
  }

  private presentJob(j: ImportJob) {
    return {
      id: j.id,
      type: j.type,
      fileName: j.fileName,
      status: j.status,
      headers: j.headers as string[],
      mapping: (j.mapping as Mapping | null) ?? null,
      options: j.options ? (j.options as Omit<Options, 'mapping'>) : null,
      counts: {
        total: j.totalRows,
        valid: j.validRows,
        invalid: j.invalidRows,
        duplicate: j.duplicateRows,
        imported: j.importedRows,
        skipped: j.skippedRows,
        failed: j.failedRows,
      },
      error: j.error,
      startedAt: j.startedAt,
      finishedAt: j.finishedAt,
      createdAt: j.createdAt,
    };
  }

  async list() {
    const rows = await this.prisma.db.importJob.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
    return rows.map((j) => this.presentJob(j));
  }

  async get(id: string) {
    const job = await this.loadJob(id);
    return { ...this.presentJob(job), plans: job.mapping ? await this.planSummary(job) : [] };
  }

  async cancel(id: string) {
    const job = await this.loadJob(id);
    if (job.status === 'IMPORTING') throw new AppError('IMPORT_RUNNING', 'This import is running — wait for it to finish', HttpStatus.CONFLICT);
    if (job.status === 'CANCELLED') return this.get(id);
    if (job.importedRows > 0) throw new AppError('IMPORT_DONE', 'Members were already imported from this file; it cannot be cancelled', HttpStatus.CONFLICT);
    await this.prisma.db.importJob.update({ where: { id }, data: { status: 'CANCELLED' } });
    await this.audit.log({ action: 'import.cancelled', entityType: 'ImportJob', entityId: id, summary: `Cancelled import of "${job.fileName}"` });
    return this.get(id);
  }

  private assertEditable(job: ImportJob) {
    if (job.status === 'IMPORTING') throw new AppError('IMPORT_RUNNING', 'This import is running — wait for it to finish', HttpStatus.CONFLICT);
    if (job.status === 'CANCELLED') throw new AppError('IMPORT_CANCELLED', 'This import was cancelled — upload the file again', HttpStatus.CONFLICT);
    if (job.status === 'COMPLETED') throw new AppError('IMPORT_DONE', 'This import is finished', HttpStatus.CONFLICT);
  }

  // ---------- Mapping and checking ----------

  /** Plans found in the sheet, how each will be used, and how many rows use it. */
  private async planSummary(job: ImportJob) {
    // Every row with a plan name counts — invalid ones too, since choosing CREATE / EXISTING can fix them.
    const mapping = job.mapping as Mapping;
    const rows = await this.prisma.db.importRow.findMany({ where: { jobId: job.id }, select: { raw: true, overrides: true, normalized: true } });
    const counts = new Map<string, { name: string; rows: number }>();
    for (const r of rows) {
      const name = this.cell(r, mapping, 'plan');
      if (!name && !(r.normalized as NormalizedRow | null)?.membership) continue;
      const e = counts.get(name) ?? { name, rows: 0 };
      e.rows++;
      counts.set(name, e);
    }
    const resolved = await this.resolvePlans([...counts.keys()], (job.options as Omit<Options, 'mapping'> | null)?.plans ?? []);
    return [...counts.values()]
      .map((c) => {
        const r = resolved.get(c.name)!;
        return { name: c.name || '(no plan name)', rows: c.rows, action: r.kind, planId: r.kind === 'EXISTING' ? r.planId : null, planName: r.planName };
      })
      .sort((a, b) => b.rows - a.rows);
  }

  /** Each sheet plan name → existing plan (by name or choice), a plan to create, or "Imported membership". */
  private async resolvePlans(names: string[], choices: Options['plans']): Promise<Map<string, PlanResolution>> {
    const plans = await this.prisma.db.membershipPlan.findMany({
      where: { status: 'ACTIVE' },
      include: { priceOptions: { where: { isDefault: true, status: 'ACTIVE' }, take: 1 } },
    });
    const byName = new Map(plans.map((p) => [p.name.toLowerCase(), p]));
    const byId = new Map(plans.map((p) => [p.id, p]));
    const choice = new Map(choices.map((c) => [c.name.trim().toLowerCase(), c]));
    const existing = (p: (typeof plans)[number]): PlanResolution => {
      const o = p.priceOptions[0];
      return {
        kind: 'EXISTING',
        planId: p.id,
        planName: p.name,
        price: o ? (o.salePrice ?? o.basePrice) : p.price,
        durationValue: o ? o.durationValue : p.durationValue,
        durationUnit: o ? o.durationUnit : p.durationUnit,
      };
    };
    const out = new Map<string, PlanResolution>();
    for (const name of names) {
      const key = name.trim().toLowerCase();
      const c = choice.get(key);
      if (c?.action === 'EXISTING') {
        const p = byId.get(c.planId!);
        if (!p) throw new AppError('PLAN_NOT_FOUND', `The plan chosen for "${name}" was not found`, 400, { fieldErrors: { plans: `Unknown plan for "${name}"` } });
        out.set(name, existing(p));
      } else if (c?.action === 'CREATE') {
        out.set(name, { kind: 'CREATE', planName: name.trim().slice(0, 120), price: c.price ?? null, durationValue: c.durationValue!, durationUnit: c.durationUnit! });
      } else if (c?.action === 'IMPORTED' || !key) {
        out.set(name, { kind: 'IMPORTED', planName: IMPORTED_PLAN });
      } else {
        const p = byName.get(key);
        out.set(name, p ? existing(p) : { kind: 'IMPORTED', planName: IMPORTED_PLAN });
      }
    }
    return out;
  }

  /** The text a field has in a row: a fix typed in review, else the mapped cell. */
  private cell(row: Pick<ImportRow, 'raw' | 'overrides'>, mapping: Mapping, field: ImportField): string {
    const over = (row.overrides as Record<string, string | null> | null)?.[field];
    if (over !== undefined) return (over ?? '').trim();
    const header = mapping[field];
    return header ? String((row.raw as Record<string, string>)[header] ?? '').trim() : '';
  }

  /** Reads and checks one row. Duplicates are decided by the caller. */
  private normalize(
    row: Pick<ImportRow, 'raw' | 'overrides'>,
    mapping: Mapping,
    opts: { dateOrder: DateOrder; defaultBranchId: string | null; branches: Map<string, string>; plans: Map<string, PlanResolution>; today: CalendarDate; currency: string },
  ): { value: NormalizedRow | null; errors: Record<string, string> } {
    const errors: Record<string, string> = {};
    const text = (f: ImportField) => this.cell(row, mapping, f);
    const optional = (f: ImportField, max: number) => {
      const v = text(f);
      if (v.length > max) errors[f] = `Too long (at most ${max} characters)`;
      return v ? v.slice(0, max) : null;
    };
    const date = (f: ImportField) => {
      const v = text(f);
      if (!v) return null;
      const d = parseDate(v, opts.dateOrder);
      if (!d) errors[f] = `"${v}" is not a date we can read`;
      return d;
    };
    const money = (f: ImportField) => {
      const v = text(f);
      if (!v) return null;
      const t = parseAmountText(v);
      const minor = t ? toMinorUnits(t, opts.currency) : null;
      if (minor == null) errors[f] = `"${v}" is not an amount`;
      return minor;
    };

    const fullName = text('fullName');
    if (fullName.length < 2) errors.fullName = 'Name is missing';
    else if (fullName.length > 150) errors.fullName = 'Too long (at most 150 characters)';
    const phoneText = text('phone');
    const phone = phoneText ? normalizePhone(phoneText) : null;
    if (!phoneText) errors.phone = 'Phone is missing';
    else if (!phone) errors.phone = `"${phoneText}" is not a phone number`;
    const email = optional('email', 200);
    if (email && !EMAIL_RE.test(email)) errors.email = `"${email}" is not an email address`;
    const genderText = text('gender');
    const gender = parseGender(genderText);
    if (gender === undefined) errors.gender = `"${genderText}" — use F or M`;
    const ecPhoneText = text('emergencyContactPhone');
    const ecPhone = ecPhoneText ? normalizePhone(ecPhoneText) : null;
    if (ecPhoneText && !ecPhone) errors.emergencyContactPhone = `"${ecPhoneText}" is not a phone number`;
    const branchText = text('branch');
    let branchId = opts.defaultBranchId;
    if (branchText) {
      branchId = opts.branches.get(branchText.toLowerCase()) ?? null;
      if (!branchId) errors.branch = `No branch called "${branchText}"`;
    }
    const dateOfBirth = date('dateOfBirth');
    if (dateOfBirth && dateOfBirth > opts.today) errors.dateOfBirth = 'Date of birth is in the future';

    // Membership: when the row has a plan or dates.
    const planText = text('plan');
    const start = date('startDate');
    let end = date('endDate');
    const price = money('price');
    let membership: NormalizedRow['membership'] = null;
    if (planText || text('startDate') || text('endDate')) {
      const plan = opts.plans.get(planText) ?? { kind: 'IMPORTED' as const, planName: IMPORTED_PLAN };
      if (!start && !errors.startDate) errors.startDate = 'Start date is needed for the membership';
      if (start && !end && !errors.endDate) {
        const dv = plan.kind === 'IMPORTED' ? null : plan.durationValue;
        const du = plan.kind === 'IMPORTED' ? null : plan.durationUnit;
        if (dv && du) end = periodEndDate(start, dv, du);
        else errors.endDate = plan.kind === 'IMPORTED' ? 'End date is needed (no plan length to work it out)' : `End date is needed ("${plan.planName}" has no fixed length)`;
      }
      if (start && end && end < start) errors.endDate = 'End date is before the start date';
      const planPrice = plan.kind === 'EXISTING' ? plan.price : plan.kind === 'CREATE' ? (plan.price ?? 0) : 0;
      if (start && end) membership = { planKey: planText, planName: plan.planName, startDate: start, endDate: end, price: price ?? planPrice };
    }

    // Payment: when an amount is given.
    const paid = money('amountPaid');
    const methodText = text('paymentMethod');
    const paidOn = date('paymentDate');
    let payment: NormalizedRow['payment'] = null;
    if (paid != null && paid > 0) {
      const m = parseMethod(methodText) ?? { method: 'CASH' as const };
      const on = paidOn ?? start ?? opts.today;
      if (on > opts.today) errors.paymentDate = 'Payment date is in the future';
      payment = { amount: paid, method: m.method, methodOther: m.other ?? null, paidOn: on, reference: optional('paymentReference', 120) };
    }

    const registrationDate = date('registrationDate') ?? start ?? opts.today;
    if (Object.keys(errors).length || !phone) return { value: null, errors };
    return {
      value: {
        fullName,
        phone,
        email: email?.toLowerCase() ?? null,
        gender: gender ?? null,
        dateOfBirth,
        address: optional('address', 300),
        emergencyContactName: optional('emergencyContactName', 150),
        emergencyContactPhone: ecPhone,
        registrationDate,
        branchId,
        notes: optional('notes', 2000),
        membership,
        payment,
      },
      errors,
    };
  }

  private async context(options: Omit<Options, 'mapping'>, planNames: string[]) {
    const branches = await this.prisma.db.branch.findMany({ where: { status: 'ACTIVE' }, select: { id: true, name: true } });
    if (options.branchId && !branches.some((b) => b.id === options.branchId)) {
      throw new AppError('BRANCH_NOT_FOUND', 'Branch not found', 400, { fieldErrors: { branchId: 'Unknown branch' } });
    }
    return {
      dateOrder: options.dateOrder,
      defaultBranchId: options.branchId ?? (branches.length === 1 ? branches[0].id : null),
      branches: new Map(branches.map((b) => [b.name.toLowerCase(), b.id])),
      plans: await this.resolvePlans(planNames, options.plans),
      today: gymToday(),
      currency: currentTenant().currency,
    };
  }

  /** Who already has a phone: existing members (not merged) by phone → "M00012 Jane Doe". */
  private async existingPhones(phones: string[]) {
    const out = new Map<string, string>();
    for (let i = 0; i < phones.length; i += 1000) {
      const rows = await this.prisma.db.member.findMany({
        where: { phone: { in: phones.slice(i, i + 1000) }, mergedIntoId: null },
        select: { phone: true, memberNumber: true, fullName: true },
      });
      for (const r of rows) if (!out.has(r.phone)) out.set(r.phone, `${r.memberNumber} ${r.fullName}`);
    }
    return out;
  }

  /** Saves the column choices and checks every row: VALID, INVALID (with reasons) or DUPLICATE. */
  async map(id: string, input: Options) {
    const job = await this.loadJob(id);
    this.assertEditable(job);
    const headers = new Set(job.headers as string[]);
    const unknown = Object.entries(input.mapping).filter(([, h]) => h && !headers.has(h));
    if (unknown.length) {
      throw new AppError('UNKNOWN_COLUMN', `Column "${unknown[0][1]}" is not in the file`, 400, { fieldErrors: Object.fromEntries(unknown.map(([f]) => [f, 'Not a column in the file'])) });
    }
    const { mapping, ...options } = input;
    await this.prisma.db.importJob.update({ where: { id }, data: { mapping, options: options as Prisma.InputJsonValue } });
    await this.validateAll(id, mapping, options);
    return this.get(id);
  }

  private async validateAll(jobId: string, mapping: Mapping, options: Omit<Options, 'mapping'>) {
    const rows = await this.prisma.db.importRow.findMany({ where: { jobId, status: { notIn: ['IMPORTED'] } }, orderBy: { rowNumber: 'asc' } });
    const planNames = [...new Set(rows.map((r) => this.cell(r, mapping, 'plan')))];
    const c = await this.context(options, planNames);
    const results = rows.map((r) => ({ row: r, ...this.normalize(r, mapping, c) }));
    const existing = await this.existingPhones([...new Set(results.map((r) => r.value?.phone).filter((p): p is string => !!p))]);
    // Phones of rows already imported from this file count as "in the file".
    const imported = await this.prisma.db.importRow.findMany({ where: { jobId, status: 'IMPORTED' }, select: { rowNumber: true, normalized: true } });
    const firstRow = new Map<string, number>();
    for (const r of imported) {
      const p = (r.normalized as NormalizedRow | null)?.phone;
      if (p && !firstRow.has(p)) firstRow.set(p, r.rowNumber);
    }
    const updates: { id: string; status: ImportRowStatus; normalized: Prisma.InputJsonValue | typeof Prisma.DbNull; errors: Prisma.InputJsonValue | typeof Prisma.DbNull; duplicateOf: string | null }[] = [];
    for (const r of results) {
      if (r.row.status === 'SKIPPED') {
        updates.push({ id: r.row.id, status: 'SKIPPED', normalized: r.value ?? Prisma.DbNull, errors: Object.keys(r.errors).length ? r.errors : Prisma.DbNull, duplicateOf: null });
        continue;
      }
      if (!r.value) {
        updates.push({ id: r.row.id, status: 'INVALID', normalized: Prisma.DbNull, errors: r.errors, duplicateOf: null });
        continue;
      }
      const inDb = existing.get(r.value.phone);
      const inFile = firstRow.get(r.value.phone);
      if (inFile === undefined) firstRow.set(r.value.phone, r.row.rowNumber);
      const duplicateOf = inDb ? `Member ${inDb}` : inFile !== undefined ? `Row ${inFile}` : null;
      updates.push({ id: r.row.id, status: duplicateOf ? 'DUPLICATE' : 'VALID', normalized: r.value as unknown as Prisma.InputJsonValue, errors: Prisma.DbNull, duplicateOf });
    }
    for (let i = 0; i < updates.length; i += 500) {
      await this.prisma.db.$transaction(
        updates.slice(i, i + 500).map((u) =>
          this.prisma.db.importRow.update({ where: { id: u.id }, data: { status: u.status, normalized: u.normalized, errors: u.errors, duplicateOf: u.duplicateOf } }),
        ),
      );
    }
    await this.recount(jobId, 'VALIDATED');
  }

  private async recount(jobId: string, status?: ImportJob['status']) {
    const groups = await this.prisma.db.importRow.groupBy({ by: ['status'], where: { jobId }, _count: { _all: true } });
    const n = (s: ImportRowStatus) => groups.find((g) => g.status === s)?._count._all ?? 0;
    return this.prisma.db.importJob.update({
      where: { id: jobId },
      data: {
        validRows: n('VALID'),
        invalidRows: n('INVALID'),
        duplicateRows: n('DUPLICATE'),
        importedRows: n('IMPORTED'),
        skippedRows: n('SKIPPED'),
        failedRows: n('FAILED'),
        ...(status ? { status } : {}),
      },
    });
  }

  // ---------- Review ----------

  private presentRow(r: ImportRow) {
    return {
      rowNumber: r.rowNumber,
      status: r.status,
      raw: r.raw as Record<string, string>,
      /** Fixes typed in review (field → text). */
      overrides: (r.overrides as Record<string, string | null> | null) ?? null,
      /** What will be created (null while not readable). */
      normalized: (r.normalized as NormalizedRow | null) ?? null,
      /** field → problem; "_" for a problem with the whole row. */
      errors: (r.errors as Record<string, string> | null) ?? null,
      duplicateOf: r.duplicateOf,
      memberId: r.memberId,
      subscriptionId: r.subscriptionId,
      paymentId: r.paymentId,
    };
  }

  async rows(id: string, q: z.infer<typeof importRowsQuerySchema>) {
    await this.loadJob(id);
    const where: Prisma.ImportRowWhereInput = {
      jobId: id,
      ...(q.status === 'PROBLEMS' ? { status: { in: ['INVALID', 'DUPLICATE', 'FAILED'] } } : q.status ? { status: q.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.db.importRow.findMany({ where, orderBy: { rowNumber: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.db.importRow.count({ where }),
    ]);
    return { items: rows.map((r) => this.presentRow(r)), total, page: q.page, pageSize: q.pageSize };
  }

  /** Fix cells of one row (re-checked at once), skip it, or bring a skipped row back. */
  async updateRow(id: string, rowNumber: number, input: z.infer<typeof importRowUpdateSchema>) {
    const job = await this.loadJob(id);
    this.assertEditable(job);
    if (!job.mapping) throw new AppError('NOT_MAPPED', 'Choose the columns first', HttpStatus.CONFLICT);
    const row = await this.prisma.db.importRow.findUnique({ where: { jobId_rowNumber: { jobId: id, rowNumber } } });
    if (!row) throw notFound('Row');
    if (row.status === 'IMPORTED') throw new AppError('ROW_IMPORTED', 'This row was already imported — edit the member instead', HttpStatus.CONFLICT);
    const overrides = { ...((row.overrides as Record<string, string | null> | null) ?? {}), ...(input.values ?? {}) };
    await this.prisma.db.importRow.update({
      where: { id: row.id },
      data: { overrides, ...(input.skip === true ? { status: 'SKIPPED' } : input.skip === false && row.status === 'SKIPPED' ? { status: 'PENDING' } : {}) },
    });
    // Re-check the whole file so duplicate links stay right (fast: no writes outside rows).
    await this.validateAll(id, job.mapping as Mapping, job.options as Omit<Options, 'mapping'>);
    const fresh = await this.prisma.db.importRow.findUniqueOrThrow({ where: { id: row.id } });
    return { row: this.presentRow(fresh), job: await this.get(id) };
  }

  /** Rows that were not imported, with the original cells and why — to fix in a spreadsheet and upload again. */
  async problemsCsv(id: string) {
    const job = await this.loadJob(id);
    const headers = job.headers as string[];
    const rows = await this.prisma.db.importRow.findMany({ where: { jobId: id, status: { notIn: ['IMPORTED', 'VALID', 'PENDING'] } }, orderBy: { rowNumber: 'asc' } });
    const reason = (r: ImportRow) =>
      r.status === 'DUPLICATE'
        ? `Duplicate of ${r.duplicateOf}`
        : r.status === 'SKIPPED'
          ? 'Skipped'
          : Object.entries((r.errors as Record<string, string> | null) ?? {})
              .map(([f, m]) => (f === '_' ? m : `${f}: ${m}`))
              .join('; ');
    return toCsv([
      ['Row', 'Status', 'Problem', ...headers],
      ...rows.map((r) => [r.rowNumber, r.status, reason(r), ...headers.map((h) => (r.raw as Record<string, string>)[h] ?? '')]),
    ]);
  }

  // ---------- Import ----------

  /** Starts the import in the background; poll GET /imports/:id. Safe to run again: imported rows are never imported twice. */
  async run(id: string) {
    const job = await this.loadJob(id);
    if (!job.mapping) throw new AppError('NOT_MAPPED', 'Choose the columns first', HttpStatus.CONFLICT);
    if (job.status === 'CANCELLED') throw new AppError('IMPORT_CANCELLED', 'This import was cancelled — upload the file again', HttpStatus.CONFLICT);
    // Every row to import may add a member: check the plan's member limit first.
    const importing = await this.prisma.db.importRow.count({ where: { jobId: id, status: { in: (job.options as { duplicates?: string } | null)?.duplicates === 'IMPORT' ? ['VALID', 'DUPLICATE', 'FAILED'] : ['VALID', 'FAILED'] } } });
    if (importing) await this.saas.assertCanAdd('members', importing);
    const stale = job.status === 'IMPORTING' && job.updatedAt < new Date(Date.now() - 10 * 60_000);
    const claimed = await this.prisma.db.importJob.updateMany({
      where: { id, OR: [{ status: { in: ['VALIDATED', 'COMPLETED_WITH_ERRORS', 'FAILED'] } }, ...(stale ? [{ status: 'IMPORTING' as const }] : [])] },
      data: { status: 'IMPORTING', startedAt: new Date(), finishedAt: null, error: null },
    });
    if (!claimed.count) {
      throw new AppError(
        job.status === 'IMPORTING' ? 'IMPORT_RUNNING' : 'IMPORT_DONE',
        job.status === 'IMPORTING' ? 'This import is already running' : 'Nothing left to import',
        HttpStatus.CONFLICT,
      );
    }
    // Runs after the response, in this request's context (gym, user).
    void this.process(id).catch(async (e: unknown) => {
      this.log.error(`Import ${id} failed: ${e instanceof Error ? e.stack : String(e)}`);
      await this.prisma.db.importJob.update({ where: { id }, data: { status: 'FAILED', error: e instanceof Error ? e.message.slice(0, 500) : 'Import failed', finishedAt: new Date() } });
    });
    return this.get(id);
  }

  private async process(id: string) {
    const job = await this.loadJob(id);
    const options = job.options as Omit<Options, 'mapping'>;
    const statuses: ImportRowStatus[] = options.duplicates === 'IMPORT' ? ['VALID', 'DUPLICATE', 'FAILED'] : ['VALID', 'FAILED'];
    const rows = await this.prisma.db.importRow.findMany({ where: { jobId: id, status: { in: statuses } }, orderBy: { rowNumber: 'asc' } });
    const plans = await this.planCache();
    let done = 0;
    for (const row of rows) {
      const n = row.normalized as NormalizedRow | null;
      if (!n) continue; // FAILED rows that were never readable stay FAILED
      try {
        const ids = await this.prisma.db.$transaction((tx) => this.importRow(tx, job, row.rowNumber, n, plans), { timeout: 20_000 });
        await this.prisma.db.importRow.update({ where: { id: row.id }, data: { status: 'IMPORTED', errors: Prisma.DbNull, ...ids } });
      } catch (e) {
        // A plan created inside the rolled-back transaction does not exist: look it up again next time.
        plans.forget();
        const message = e instanceof AppError ? (e.getResponse() as { message?: string }).message : e instanceof Error ? e.message : 'Could not import';
        await this.prisma.db.importRow.update({ where: { id: row.id }, data: { status: 'FAILED', errors: { _: String(message).slice(0, 500) } } });
      }
      if (++done % 100 === 0) await this.recount(id); // progress (also keeps the job fresh)
    }
    const final = await this.recount(id);
    const status = final.failedRows > 0 ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED';
    await this.prisma.db.importJob.update({ where: { id }, data: { status, finishedAt: new Date() } });
    await this.audit.log({
      action: 'import.completed',
      entityType: 'ImportJob',
      entityId: id,
      summary: `Imported ${final.importedRows} members from "${job.fileName}" (${final.skippedRows + final.duplicateRows + final.invalidRows} not imported, ${final.failedRows} failed)`,
      after: { imported: final.importedRows, skipped: final.skippedRows, duplicate: final.duplicateRows, invalid: final.invalidRows, failed: final.failedRows },
    });
  }

  /** Plan + default price option per plan name, created on first use (CREATE / "Imported membership"). */
  private async planCache() {
    const cache = new Map<string, { plan: MembershipPlan; option: PlanPriceOption }>();
    return {
      get: async (tx: ScopedTx, name: string, create: { price: number; durationValue: number; durationUnit: DurationUnit; isPublic: boolean }) => {
        const key = name.toLowerCase();
        const hit = cache.get(key);
        if (hit) return hit;
        let plan = await tx.membershipPlan.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } });
        if (!plan) {
          plan = await tx.membershipPlan.create({
            data: { tenantId: currentTenant().id, name, price: create.price, durationValue: create.durationValue, durationUnit: create.durationUnit, isPublic: create.isPublic },
          });
        }
        let option = await tx.planPriceOption.findFirst({ where: { planId: plan.id, isDefault: true } });
        if (!option) {
          option = await tx.planPriceOption.create({
            data: {
              tenantId: currentTenant().id,
              planId: plan.id,
              label: `${plan.durationValue} ${plan.durationUnit.toLowerCase()}${plan.durationValue === 1 ? '' : 's'}`,
              pricingKind: 'PERIOD',
              durationValue: plan.durationValue,
              durationUnit: plan.durationUnit,
              currency: currentTenant().currency,
              basePrice: plan.price,
              isDefault: true,
            },
          });
        }
        const v = { plan, option };
        cache.set(key, v);
        return v;
      },
      forget: () => cache.clear(),
    };
  }

  private async importRow(tx: ScopedTx, job: ImportJob, rowNumber: number, n: NormalizedRow, plans: Awaited<ReturnType<ImportsService['planCache']>>) {
    const tenant = currentTenant();
    const { memberSeq } = await tx.tenant.update({ where: { id: tenant.id }, data: { memberSeq: { increment: 1 } }, select: { memberSeq: true } });
    const member = await tx.member.create({
      data: {
        tenantId: tenant.id,
        memberNumber: `M${String(memberSeq).padStart(5, '0')}`,
        fullName: n.fullName,
        phone: n.phone,
        email: n.email,
        gender: n.gender,
        dateOfBirth: n.dateOfBirth ? toDbDate(n.dateOfBirth) : null,
        address: n.address,
        emergencyContactName: n.emergencyContactName,
        emergencyContactPhone: n.emergencyContactPhone,
        registrationDate: toDbDate(n.registrationDate),
        branchId: n.branchId,
        notes: n.notes,
        registrationSource: 'IMPORT',
        importJobId: job.id,
        createdById: ctx().userId,
      },
    });
    let subscriptionId: string | null = null;
    if (n.membership) {
      const m = n.membership;
      const resolved = (await this.resolvePlans([m.planKey], (job.options as Omit<Options, 'mapping'>).plans)).get(m.planKey)!;
      const { plan, option } =
        resolved.kind === 'EXISTING'
          ? await this.existingPlan(tx, resolved.planId)
          : resolved.kind === 'CREATE'
            ? await plans.get(tx, resolved.planName, { price: resolved.price ?? m.price, durationValue: resolved.durationValue, durationUnit: resolved.durationUnit, isPublic: true })
            : await plans.get(tx, IMPORTED_PLAN, { price: 0, durationValue: 1, durationUnit: 'MONTH', isPublic: false });
      const sub = await tx.subscription.create({
        data: {
          tenantId: tenant.id,
          memberId: member.id,
          planId: plan.id,
          planName: plan.name,
          priceOptionId: option.id,
          priceOptionName: option.label,
          pricingKind: option.pricingKind,
          durationValue: option.durationValue,
          durationUnit: option.durationUnit,
          visitLimit: option.visitLimit,
          currency: tenant.currency,
          kind: 'NEW',
          startDate: toDbDate(m.startDate),
          endDate: toDbDate(m.endDate),
          listPrice: m.price,
          discountAmount: 0,
          price: m.price,
          branchId: n.branchId,
          createdById: ctx().userId,
        },
      });
      subscriptionId = sub.id;
    }
    let paymentId: string | null = null;
    if (n.payment) {
      const p = n.payment;
      paymentId = await this.payments.recordInTx(
        tx,
        {
          payer: { memberId: member.id },
          amount: p.amount,
          method: p.method,
          methodOther: p.methodOther,
          reference: p.reference,
          paidAt: zonedDateTime(p.paidOn, '12:00', tenant.timezone),
          notes: `Imported from "${job.fileName}" (row ${rowNumber})`,
          branchId: n.branchId,
        },
        subscriptionId && n.membership!.price > 0
          ? { mode: 'list', list: [{ subscriptionId, amount: Math.min(p.amount, n.membership!.price) }] }
          : { mode: 'none' },
        member.fullName,
      );
    }
    return { memberId: member.id, subscriptionId, paymentId };
  }

  private async existingPlan(tx: ScopedTx, planId: string) {
    const plan = await tx.membershipPlan.findUniqueOrThrow({ where: { id: planId } });
    const option = await tx.planPriceOption.findFirst({ where: { planId, isDefault: true } });
    if (!option) throw new AppError('NO_PRICE_OPTION', `"${plan.name}" has no price option`);
    return { plan, option };
  }
}
