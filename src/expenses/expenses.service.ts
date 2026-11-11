import { ForbiddenException, HttpStatus, Injectable } from '@nestjs/common';
import type { Expense, ExpenseCategory, Prisma } from '@prisma/client';
import type { z } from 'zod';
import {
  addDays,
  type createExpenseSchema,
  type expenseCategorySchema,
  type expenseListQuerySchema,
  type payExpenseSchema,
  type updateExpenseCategorySchema,
  type updateExpenseSchema,
} from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday, hasPermission } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { StorageService } from '../files/storage.service';
import { BranchesService } from '../branches/branches.service';

const STARTER_CATEGORIES = ['Rent', 'Salaries', 'Utilities (water, power, internet)', 'Equipment', 'Maintenance & repairs', 'Cleaning', 'Marketing', 'Supplies', 'Other'];

type Full = Expense & { category: ExpenseCategory | null; branch: { id: string; name: string } | null };
const FULL = { category: true, branch: { select: { id: true, name: true } } } as const;

/**
 * Expenses. Desk staff (expenses.record) record what they spent — usually petty cash — and it
 * waits as DRAFT; they see only their own. Managers (expenses.manage) see all, approve, pay and
 * void. Paid expenses count against revenue on the day they were paid.
 */
@Injectable()
export class ExpensesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly branches: BranchesService,
  ) {}

  private get manager() {
    return hasPermission('expenses.manage');
  }

  // ---------- Categories ----------

  async listCategories(includeInactive: boolean) {
    const rows = await this.prisma.db.expenseCategory.findMany({ where: includeInactive ? {} : { isActive: true }, orderBy: { name: 'asc' } });
    return rows.map((c) => ({ id: c.id, name: c.name, isActive: c.isActive }));
  }

  private async assertCategoryName(name: string, exceptId?: string) {
    const clash = await this.prisma.db.expenseCategory.findFirst({ where: { name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) } });
    if (clash) throw new AppError('DUPLICATE_CATEGORY', `A category named "${clash.name}" already exists`, HttpStatus.CONFLICT, { fieldErrors: { name: 'Name already used' } });
  }

  async createCategory(input: z.infer<typeof expenseCategorySchema>) {
    await this.assertCategoryName(input.name);
    const c = await this.prisma.db.expenseCategory.create({ data: { tenantId: currentTenant().id, name: input.name } });
    await this.audit.log({ action: 'expense.category_created', entityType: 'ExpenseCategory', entityId: c.id, summary: `Added expense category "${c.name}"` });
    return { id: c.id, name: c.name, isActive: c.isActive };
  }

  async updateCategory(id: string, input: z.infer<typeof updateExpenseCategorySchema>) {
    const c = await this.prisma.db.expenseCategory.findUnique({ where: { id } });
    if (!c) throw notFound('Category');
    if (input.name && input.name !== c.name) await this.assertCategoryName(input.name, id);
    const u = await this.prisma.db.expenseCategory.update({ where: { id }, data: input });
    await this.audit.log({ action: 'expense.category_updated', entityType: 'ExpenseCategory', entityId: id, summary: `Updated expense category "${u.name}"`, after: input });
    return { id: u.id, name: u.name, isActive: u.isActive };
  }

  /** Common categories, only while the gym has none. */
  async starterCategories() {
    if (await this.prisma.db.expenseCategory.count()) throw new AppError('CATEGORIES_EXIST', 'Starter categories can only be added before you create your own', HttpStatus.CONFLICT);
    await this.prisma.db.expenseCategory.createMany({ data: STARTER_CATEGORIES.map((name) => ({ tenantId: currentTenant().id, name })) });
    await this.audit.log({ action: 'expense.category_starter_set', entityType: 'ExpenseCategory', summary: 'Added starter expense categories' });
    return this.listCategories(false);
  }

  private async assertCategory(id: string | null | undefined) {
    if (!id) return;
    const c = await this.prisma.db.expenseCategory.findUnique({ where: { id } });
    if (!c) throw new AppError('CATEGORY_NOT_FOUND', 'Category not found', HttpStatus.BAD_REQUEST, { fieldErrors: { categoryId: 'Unknown category' } });
    if (!c.isActive) throw new AppError('CATEGORY_INACTIVE', `"${c.name}" is no longer used`, HttpStatus.BAD_REQUEST, { fieldErrors: { categoryId: 'Inactive category' } });
  }

  // ---------- Expenses ----------

  private async names(ids: (string | null)[]) {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const users = unique.length ? await this.prisma.system.user.findMany({ where: { id: { in: unique } }, select: { id: true, fullName: true } }) : [];
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  private present(e: Full, names: Map<string, string>) {
    const me = ctx().userId;
    const mine = e.recordedById === me;
    const name = (id: string | null) => (id ? (names.get(id) ?? null) : null);
    return {
      id: e.id,
      description: e.description,
      amount: e.amount,
      currency: e.currency,
      expenseDate: fromDbDate(e.expenseDate)!,
      status: e.status,
      category: e.category ? { id: e.category.id, name: e.category.name } : null,
      branch: e.branch,
      vendorName: e.vendorName,
      paymentMethod: e.paymentMethod,
      reference: e.reference,
      notes: e.notes,
      receiptUrl: e.receiptPath ? `/api/files/${e.receiptPath}` : null,
      /** When it was (or, while DRAFT, was said to be) paid. */
      paidAt: e.paidAt,
      recordedBy: name(e.recordedById),
      approvedBy: name(e.approvedById),
      approvedAt: e.approvedAt,
      paidBy: name(e.paidById),
      voidedAt: e.voidedAt,
      voidedBy: name(e.voidedById),
      voidReason: e.voidReason,
      isMine: mine,
      /** What the viewer may do now. */
      can: {
        edit: e.status !== 'VOID' && (this.manager || (mine && e.status === 'DRAFT')),
        approve: this.manager && e.status === 'DRAFT',
        pay: this.manager && (e.status === 'DRAFT' || e.status === 'APPROVED'),
        void: e.status !== 'VOID' && (this.manager || (mine && e.status === 'DRAFT')),
      },
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
    };
  }

  private async presentOne(e: Full) {
    return this.present(e, await this.names([e.recordedById, e.approvedById, e.paidById, e.voidedById]));
  }

  /** Managers see every expense; others only the ones they recorded (404 otherwise). */
  private async load(id: string) {
    const e = await this.prisma.db.expense.findUnique({ where: { id }, include: FULL });
    if (!e || (!this.manager && e.recordedById !== ctx().userId)) throw notFound('Expense');
    return e;
  }

  /** Same default as members: the recorder's branch, else the gym's only active branch. */
  private async defaultBranchId(): Promise<string | null> {
    const staffId = ctx().staffMembershipId;
    if (staffId) {
      const staff = await this.prisma.db.staffMembership.findUnique({ where: { id: staffId }, include: { branch: true } });
      if (staff?.branch?.status === 'ACTIVE') return staff.branch.id;
    }
    const active = await this.prisma.db.branch.findMany({ where: { status: 'ACTIVE' }, select: { id: true }, take: 2 });
    return active.length === 1 ? active[0].id : null;
  }

  private paidAtOf(input?: { paidAt?: string }) {
    const at = input?.paidAt ? new Date(input.paidAt) : new Date();
    if (at.getTime() > Date.now() + 5 * 60_000) throw new AppError('VALIDATION_FAILED', 'Paid time is in the future', 400, { fieldErrors: { paidAt: 'In the future' } });
    return at;
  }

  async create(input: z.infer<typeof createExpenseSchema>) {
    await this.assertCategory(input.categoryId);
    if (input.branchId) await this.branches.assertBranch(input.branchId);
    const branchId = input.branchId !== undefined ? input.branchId : await this.defaultBranchId();
    const expenseDate = input.expenseDate ?? gymToday();
    if (expenseDate > addDays(gymToday(), 366)) throw new AppError('VALIDATION_FAILED', 'Date is too far ahead', 400, { fieldErrors: { expenseDate: 'Too far ahead' } });
    const me = ctx().userId ?? null;
    const paidAt = input.paid ? this.paidAtOf(input.paid) : null;
    const status = this.manager ? (input.paid ? 'PAID' : 'APPROVED') : 'DRAFT';
    const e = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.expense.create({
        data: {
          tenantId: currentTenant().id,
          branchId,
          categoryId: input.categoryId ?? null,
          description: input.description,
          amount: input.amount,
          currency: currentTenant().currency,
          expenseDate: toDbDate(expenseDate),
          status,
          vendorName: input.vendorName,
          notes: input.notes,
          paymentMethod: input.paid?.method ?? null,
          reference: input.paid?.reference ?? null,
          paidAt,
          recordedById: me,
          ...(this.manager ? { approvedById: me, approvedAt: new Date() } : {}),
          ...(status === 'PAID' ? { paidById: me } : {}),
        },
        include: FULL,
      });
      await this.audit.log(
        { action: 'expense.recorded', entityType: 'Expense', entityId: row.id, summary: `Recorded expense "${row.description}" (${status.toLowerCase()})`, after: { amount: row.amount, status } },
        tx,
      );
      return row;
    });
    return this.presentOne(e);
  }

  async get(id: string) {
    return this.presentOne(await this.load(id));
  }

  async update(id: string, input: z.infer<typeof updateExpenseSchema>) {
    const e = await this.load(id);
    if (e.status === 'VOID') throw new AppError('EXPENSE_VOID', 'This expense was voided', HttpStatus.CONFLICT);
    if (!this.manager && e.status !== 'DRAFT') throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only a manager can change an approved expense' });
    if (input.categoryId) await this.assertCategory(input.categoryId);
    if (input.branchId) await this.branches.assertBranch(input.branchId);
    const { categoryId, branchId, expenseDate, ...plain } = input;
    const data: Prisma.ExpenseUncheckedUpdateInput = {
      ...plain,
      ...(expenseDate ? { expenseDate: toDbDate(expenseDate) } : {}),
      ...(categoryId !== undefined ? { categoryId } : {}),
      ...(branchId !== undefined ? { branchId } : {}),
    };
    const { before, after, changed } = diff({ ...e, expenseDate: fromDbDate(e.expenseDate) }, input as Record<string, unknown>);
    if (!changed.length) return this.presentOne(e);
    const u = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.expense.update({ where: { id }, data, include: FULL });
      await this.audit.log({ action: 'expense.updated', entityType: 'Expense', entityId: id, summary: `Changed expense "${row.description}" (${changed.join(', ')})`, before, after }, tx);
      return row;
    });
    return this.presentOne(u);
  }

  /** DRAFT → APPROVED, or PAID when the recorder said it was already paid (petty cash). */
  async approve(id: string) {
    const e = await this.load(id);
    if (e.status !== 'DRAFT') throw new AppError('NOT_DRAFT', 'Only an expense waiting for approval can be approved', HttpStatus.CONFLICT);
    const paid = !!(e.paymentMethod && e.paidAt);
    const me = ctx().userId ?? null;
    const u = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.expense.update({
        where: { id },
        data: { status: paid ? 'PAID' : 'APPROVED', approvedById: me, approvedAt: new Date(), ...(paid ? { paidById: me } : {}) },
        include: FULL,
      });
      await this.audit.log({ action: 'expense.approved', entityType: 'Expense', entityId: id, summary: `Approved expense "${row.description}"${paid ? ' (already paid)' : ''}` }, tx);
      return row;
    });
    return this.presentOne(u);
  }

  async pay(id: string, input: z.infer<typeof payExpenseSchema>) {
    const e = await this.load(id);
    if (e.status !== 'DRAFT' && e.status !== 'APPROVED') throw new AppError('NOT_PAYABLE', e.status === 'PAID' ? 'This expense is already paid' : 'This expense was voided', HttpStatus.CONFLICT);
    const me = ctx().userId ?? null;
    const u = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.expense.update({
        where: { id },
        data: {
          status: 'PAID',
          paymentMethod: input.method,
          reference: input.reference,
          paidAt: this.paidAtOf(input),
          paidById: me,
          ...(e.status === 'DRAFT' ? { approvedById: me, approvedAt: new Date() } : {}),
        },
        include: FULL,
      });
      await this.audit.log({ action: 'expense.paid', entityType: 'Expense', entityId: id, summary: `Paid expense "${row.description}"` }, tx);
      return row;
    });
    return this.presentOne(u);
  }

  async void(id: string, reason: string) {
    const e = await this.load(id);
    if (e.status === 'VOID') throw new AppError('EXPENSE_VOID', 'This expense was already voided', HttpStatus.CONFLICT);
    if (!this.manager && e.status !== 'DRAFT') throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only a manager can void an approved expense' });
    const u = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.expense.update({ where: { id }, data: { status: 'VOID', voidedAt: new Date(), voidedById: ctx().userId ?? null, voidReason: reason }, include: FULL });
      await this.audit.log({ action: 'expense.voided', entityType: 'Expense', entityId: id, summary: `Voided expense "${row.description}"`, reason, before: { status: e.status } }, tx);
      return row;
    });
    return this.presentOne(u);
  }

  async setReceipt(id: string, file: Express.Multer.File | undefined) {
    const e = await this.load(id);
    if (e.status === 'VOID') throw new AppError('EXPENSE_VOID', 'This expense was voided', HttpStatus.CONFLICT);
    if (!this.manager && e.status !== 'DRAFT') throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only a manager can change an approved expense' });
    const path = await this.storage.saveImage(currentTenant().id, file);
    const u = await this.prisma.db.expense.update({ where: { id }, data: { receiptPath: path }, include: FULL });
    if (e.receiptPath) await this.storage.remove(e.receiptPath);
    return this.presentOne(u);
  }

  /** Expenses by their own date (default this month so far), newest first, with totals over the whole filter. */
  async list(q: z.infer<typeof expenseListQuerySchema>) {
    const today = gymToday();
    const from = q.from ?? `${today.slice(0, 8)}01`;
    const to = q.to ?? today;
    if (to < from) throw new AppError('VALIDATION_FAILED', '"to" must be on or after "from"', 400, { fieldErrors: { to: 'Before from' } });
    const base: Prisma.ExpenseWhereInput = {
      expenseDate: { gte: toDbDate(from), lte: toDbDate(to) },
      ...(this.manager ? {} : { recordedById: ctx().userId ?? '00000000-0000-0000-0000-000000000000' }),
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.branchId ? { branchId: q.branchId } : {}),
      ...(q.q ? { OR: [{ description: { contains: q.q, mode: 'insensitive' } }, { vendorName: { contains: q.q, mode: 'insensitive' } }, { reference: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const where: Prisma.ExpenseWhereInput = { ...base, ...(q.status === 'all' ? {} : { status: q.status }) };
    const [rows, total, byStatus] = await Promise.all([
      this.prisma.db.expense.findMany({ where, include: FULL, orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.db.expense.count({ where }),
      this.prisma.db.expense.groupBy({ by: ['status'], where: base, _sum: { amount: true }, _count: { _all: true } }),
    ]);
    const names = await this.names(rows.flatMap((e) => [e.recordedById, e.approvedById, e.paidById, e.voidedById]));
    const sum = (s: Expense['status']) => {
      const g = byStatus.find((b) => b.status === s);
      return { count: g?._count._all ?? 0, amount: g?._sum.amount ?? 0 };
    };
    return {
      from,
      to,
      items: rows.map((e) => this.present(e, names)),
      total,
      page: q.page,
      pageSize: q.pageSize,
      /** Over the dates and filters (any status filter aside); VOID not counted anywhere else. */
      totals: { waiting: sum('DRAFT'), approved: sum('APPROVED'), paid: sum('PAID'), voided: sum('VOID') },
    };
  }
}
