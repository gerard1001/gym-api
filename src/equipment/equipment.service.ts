import { ForbiddenException, HttpStatus, Injectable } from '@nestjs/common';
import type { Equipment, EquipmentMaintenance, Prisma } from '@prisma/client';
import type { z } from 'zod';
import {
  addDays,
  diffDays,
  type completeMaintenanceSchema,
  type equipmentListQuerySchema,
  type equipmentSchema,
  type maintenanceListQuerySchema,
  type reportFaultSchema,
  type scheduleMaintenanceSchema,
  type updateEquipmentSchema,
} from '../shared';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday, hasPermission } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { BranchesService } from '../branches/branches.service';
import { StorageService } from '../files/storage.service';
import { ExpensesService } from '../expenses/expenses.service';

/** Service due within this many days counts as "due". */
const DUE_SOON_DAYS = 7;

type EquipmentRow = Equipment & { branch: { id: string; name: string } | null };
type MaintenanceRow = EquipmentMaintenance & { equipment: { id: string; name: string; branchId: string | null } };

/**
 * Equipment register and maintenance. Staff (equipment.report) see the list and report faults;
 * managers (equipment.manage) keep the register, plan services and close repairs. Closing a repair
 * with a cost can record the expense in the same step.
 */
@Injectable()
export class EquipmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly branches: BranchesService,
    private readonly storage: StorageService,
    private readonly expenses: ExpensesService,
  ) {}

  // ---------- Presenting ----------

  private serviceState(e: Pick<Equipment, 'nextServiceDue' | 'status'>, today: string) {
    const due = fromDbDate(e.nextServiceDue);
    if (!due || e.status === 'RETIRED') return { due, state: null as null | 'OVERDUE' | 'DUE_SOON' | 'OK', daysUntil: null as number | null };
    const days = diffDays(today, due);
    return { due, state: days < 0 ? ('OVERDUE' as const) : days <= DUE_SOON_DAYS ? ('DUE_SOON' as const) : ('OK' as const), daysUntil: days };
  }

  private present(e: EquipmentRow, openIssues: number) {
    const today = gymToday();
    const service = this.serviceState(e, today);
    const warranty = fromDbDate(e.warrantyExpiresOn);
    return {
      id: e.id,
      name: e.name,
      category: e.category,
      brand: e.brand,
      model: e.model,
      serialNumber: e.serialNumber,
      branch: e.branch,
      purchaseDate: fromDbDate(e.purchaseDate),
      purchaseCost: e.purchaseCost,
      currency: e.currency,
      warrantyExpiresOn: warranty,
      underWarranty: !!warranty && warranty >= today,
      serviceIntervalDays: e.serviceIntervalDays,
      nextServiceDue: service.due,
      /** OVERDUE, DUE_SOON (within 7 days), OK, or null with no schedule / retired. */
      serviceState: service.state,
      daysUntilService: service.daysUntil,
      status: e.status,
      /** Open fault reports and planned work. */
      openIssues,
      notes: e.notes,
      photoUrl: e.photoPath ? `/api/files/${e.photoPath}` : null,
      retiredAt: e.retiredAt,
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
    };
  }

  private async names(ids: (string | null)[]) {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const users = unique.length ? await this.prisma.system.user.findMany({ where: { id: { in: unique } }, select: { id: true, fullName: true } }) : [];
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  private presentMaintenance(m: MaintenanceRow, names: Map<string, string>) {
    const today = gymToday();
    const scheduled = fromDbDate(m.scheduledFor);
    return {
      id: m.id,
      equipment: { id: m.equipment.id, name: m.equipment.name },
      type: m.type,
      status: m.status,
      description: m.description,
      scheduledFor: scheduled,
      /** An open item planned for an earlier day. */
      overdue: m.status === 'OPEN' && !!scheduled && scheduled < today,
      reportedBy: m.reportedById ? (names.get(m.reportedById) ?? null) : null,
      completedOn: fromDbDate(m.completedOn),
      completedBy: m.completedById ? (names.get(m.completedById) ?? null) : null,
      cost: m.cost,
      vendorName: m.vendorName,
      performedBy: m.performedBy,
      resolution: m.resolution,
      expenseId: m.expenseId,
      cancelReason: m.cancelReason,
      createdAt: m.createdAt,
    };
  }

  // ---------- Equipment ----------

  private async load(id: string) {
    const e = await this.prisma.db.equipment.findUnique({ where: { id }, include: { branch: { select: { id: true, name: true } } } });
    if (!e) throw notFound('Equipment');
    return e;
  }

  private async openCount(ids: string[]) {
    if (!ids.length) return new Map<string, number>();
    const rows = await this.prisma.db.equipmentMaintenance.groupBy({ by: ['equipmentId'], where: { equipmentId: { in: ids }, status: 'OPEN' }, _count: { _all: true } });
    return new Map(rows.map((r) => [r.equipmentId, r._count._all]));
  }

  async list(q: z.infer<typeof equipmentListQuerySchema>) {
    const today = gymToday();
    const where: Prisma.EquipmentWhereInput = {
      ...(q.status === 'all' ? {} : q.status === 'in_use' ? { status: { not: 'RETIRED' } } : { status: q.status }),
      ...(q.branchId ? { branchId: q.branchId } : {}),
      ...(q.category ? { category: { equals: q.category, mode: 'insensitive' } } : {}),
      ...(q.serviceDue ? { nextServiceDue: { lte: toDbDate(addDays(today, DUE_SOON_DAYS)) }, status: { not: 'RETIRED' } } : {}),
      ...(q.q
        ? { OR: ['name', 'brand', 'model', 'serialNumber', 'category'].map((f) => ({ [f]: { contains: q.q, mode: 'insensitive' } })) as Prisma.EquipmentWhereInput[] }
        : {}),
    };
    const rows = await this.prisma.db.equipment.findMany({ where, include: { branch: { select: { id: true, name: true } } }, orderBy: [{ status: 'asc' }, { name: 'asc' }], take: 1000 });
    const open = await this.openCount(rows.map((r) => r.id));
    const [statusCounts, due, issues, categories] = await Promise.all([
      this.prisma.db.equipment.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.db.equipment.count({ where: { status: { not: 'RETIRED' }, nextServiceDue: { lte: toDbDate(addDays(today, DUE_SOON_DAYS)) } } }),
      this.prisma.db.equipmentMaintenance.count({ where: { status: 'OPEN', type: 'REPAIR' } }),
      this.prisma.db.equipment.findMany({ where: { category: { not: null } }, distinct: ['category'], select: { category: true }, orderBy: { category: 'asc' } }),
    ]);
    const n = (s: Equipment['status']) => statusCounts.find((c) => c.status === s)?._count._all ?? 0;
    return {
      items: rows.map((r) => this.present(r, open.get(r.id) ?? 0)),
      /** Whole register, ignoring filters. */
      counts: { active: n('ACTIVE'), outOfOrder: n('OUT_OF_ORDER'), retired: n('RETIRED'), serviceDue: due, openRepairs: issues },
      /** Categories in use, for a filter. */
      categories: categories.map((c) => c.category!),
    };
  }

  async get(id: string) {
    const e = await this.load(id);
    const history = await this.prisma.db.equipmentMaintenance.findMany({
      where: { equipmentId: id },
      include: { equipment: { select: { id: true, name: true, branchId: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const names = await this.names(history.flatMap((m) => [m.reportedById, m.completedById]));
    const spent = history.filter((m) => m.status === 'DONE').reduce((t, m) => t + (m.cost ?? 0), 0);
    return {
      ...this.present(e, history.filter((m) => m.status === 'OPEN').length),
      /** Total cost of completed maintenance. */
      maintenanceCost: spent,
      maintenance: history.map((m) => this.presentMaintenance(m, names)),
    };
  }

  async create(input: z.infer<typeof equipmentSchema>) {
    if (input.branchId) await this.branches.assertBranch(input.branchId);
    const today = gymToday();
    const nextServiceDue = input.nextServiceDue ?? (input.serviceIntervalDays ? addDays(today, input.serviceIntervalDays) : null);
    const e = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.equipment.create({
        data: {
          tenantId: currentTenant().id,
          currency: currentTenant().currency,
          ...input,
          branchId: input.branchId !== undefined ? input.branchId : await this.branches.defaultForStaff(),
          purchaseDate: input.purchaseDate ? toDbDate(input.purchaseDate) : null,
          warrantyExpiresOn: input.warrantyExpiresOn ? toDbDate(input.warrantyExpiresOn) : null,
          nextServiceDue: nextServiceDue ? toDbDate(nextServiceDue) : null,
        },
        include: { branch: { select: { id: true, name: true } } },
      });
      await this.audit.log({ action: 'equipment.added', entityType: 'Equipment', entityId: row.id, summary: `Added equipment "${row.name}"` }, tx);
      return row;
    });
    return this.present(e, 0);
  }

  async update(id: string, input: z.infer<typeof updateEquipmentSchema>) {
    const e = await this.load(id);
    if (input.branchId) await this.branches.assertBranch(input.branchId);
    const { purchaseDate, warrantyExpiresOn, nextServiceDue, status, ...plain } = input;
    const data: Prisma.EquipmentUncheckedUpdateInput = {
      ...plain,
      ...(purchaseDate !== undefined ? { purchaseDate: purchaseDate ? toDbDate(purchaseDate) : null } : {}),
      ...(warrantyExpiresOn !== undefined ? { warrantyExpiresOn: warrantyExpiresOn ? toDbDate(warrantyExpiresOn) : null } : {}),
      ...(nextServiceDue !== undefined ? { nextServiceDue: nextServiceDue ? toDbDate(nextServiceDue) : null } : {}),
      ...(status ? { status, retiredAt: status === 'RETIRED' ? (e.retiredAt ?? new Date()) : null } : {}),
    };
    // Setting an interval for the first time starts the schedule from today.
    if (input.serviceIntervalDays && !e.nextServiceDue && nextServiceDue === undefined) data.nextServiceDue = toDbDate(addDays(gymToday(), input.serviceIntervalDays));
    const { before, after, changed } = diff(
      { ...e, purchaseDate: fromDbDate(e.purchaseDate), warrantyExpiresOn: fromDbDate(e.warrantyExpiresOn), nextServiceDue: fromDbDate(e.nextServiceDue) },
      input as Record<string, unknown>,
    );
    if (!changed.length) return this.present(e, (await this.openCount([id])).get(id) ?? 0);
    const u = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.equipment.update({ where: { id }, data, include: { branch: { select: { id: true, name: true } } } });
      await this.audit.log(
        {
          action: status === 'RETIRED' ? 'equipment.retired' : 'equipment.updated',
          entityType: 'Equipment',
          entityId: id,
          summary: `${status === 'RETIRED' ? 'Retired' : 'Updated'} equipment "${row.name}" (${changed.join(', ')})`,
          before,
          after,
        },
        tx,
      );
      return row;
    });
    return this.present(u, (await this.openCount([id])).get(id) ?? 0);
  }

  async setPhoto(id: string, file: Express.Multer.File | undefined) {
    const e = await this.load(id);
    const path = await this.storage.saveImage(currentTenant().id, file);
    const u = await this.prisma.db.equipment.update({ where: { id }, data: { photoPath: path }, include: { branch: { select: { id: true, name: true } } } });
    if (e.photoPath) await this.storage.remove(e.photoPath);
    return this.present(u, (await this.openCount([id])).get(id) ?? 0);
  }

  // ---------- Maintenance ----------

  private async loadMaintenance(id: string) {
    const m = await this.prisma.db.equipmentMaintenance.findUnique({ where: { id }, include: { equipment: { select: { id: true, name: true, branchId: true } } } });
    if (!m) throw notFound('Maintenance');
    return m;
  }

  private async presentOneMaintenance(m: MaintenanceRow) {
    return this.presentMaintenance(m, await this.names([m.reportedById, m.completedById]));
  }

  /** Staff report a problem; by default the machine is marked out of order at once. */
  async reportFault(equipmentId: string, input: z.infer<typeof reportFaultSchema>) {
    const e = await this.load(equipmentId);
    if (e.status === 'RETIRED') throw new AppError('EQUIPMENT_RETIRED', `"${e.name}" is retired`, HttpStatus.CONFLICT);
    const m = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.equipmentMaintenance.create({
        data: { tenantId: currentTenant().id, equipmentId, type: 'REPAIR', description: input.description, reportedById: ctx().userId ?? null },
        include: { equipment: { select: { id: true, name: true, branchId: true } } },
      });
      if (input.outOfOrder && e.status !== 'OUT_OF_ORDER') await tx.equipment.update({ where: { id: equipmentId }, data: { status: 'OUT_OF_ORDER' } });
      await this.audit.log(
        { action: 'equipment.fault_reported', entityType: 'Equipment', entityId: equipmentId, summary: `Reported a fault on "${e.name}"${input.outOfOrder ? ' (out of order)' : ''}: ${input.description}` },
        tx,
      );
      return row;
    });
    return this.presentOneMaintenance(m);
  }

  async schedule(equipmentId: string, input: z.infer<typeof scheduleMaintenanceSchema>) {
    const e = await this.load(equipmentId);
    if (e.status === 'RETIRED') throw new AppError('EQUIPMENT_RETIRED', `"${e.name}" is retired`, HttpStatus.CONFLICT);
    const m = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.equipmentMaintenance.create({
        data: {
          tenantId: currentTenant().id,
          equipmentId,
          type: input.type,
          description: input.description,
          scheduledFor: input.scheduledFor ? toDbDate(input.scheduledFor) : null,
          reportedById: ctx().userId ?? null,
        },
        include: { equipment: { select: { id: true, name: true, branchId: true } } },
      });
      await this.audit.log(
        { action: 'equipment.maintenance_planned', entityType: 'Equipment', entityId: equipmentId, summary: `Planned ${input.type.toLowerCase()} for "${e.name}"${input.scheduledFor ? ` on ${input.scheduledFor}` : ''}` },
        tx,
      );
      return row;
    });
    return this.presentOneMaintenance(m);
  }

  /** The gym's maintenance category, for expenses recorded from a repair. */
  private async maintenanceCategoryId(tx: ScopedTx) {
    const cats = await tx.expenseCategory.findMany({ where: { isActive: true }, select: { id: true, name: true } });
    return cats.find((c) => /maint|repair/i.test(c.name))?.id ?? null;
  }

  async complete(id: string, input: z.infer<typeof completeMaintenanceSchema>) {
    const m = await this.loadMaintenance(id);
    if (m.status !== 'OPEN') throw new AppError('MAINTENANCE_CLOSED', `This was already ${m.status === 'DONE' ? 'completed' : 'cancelled'}`, HttpStatus.CONFLICT);
    const today = gymToday();
    const completedOn = input.completedOn ?? today;
    if (completedOn > today) throw new AppError('VALIDATION_FAILED', 'Completed date is in the future', 400, { fieldErrors: { completedOn: 'In the future' } });
    if (input.expense && !input.cost) {
      throw new AppError('VALIDATION_FAILED', 'Enter the cost to record it as an expense', 400, { fieldErrors: { cost: 'Required to record an expense' } });
    }
    if (input.expense && !hasPermission('expenses.record') && !hasPermission('expenses.manage')) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to record expenses' });
    }
    const equipment = await this.load(m.equipmentId);
    const done = await this.prisma.db.$transaction(async (tx) => {
      let expenseId: string | null = null;
      if (input.expense && input.cost) {
        const exp = await this.expenses.createInTx(tx, {
          description: `${m.type === 'REPAIR' ? 'Repair' : m.type === 'ROUTINE' ? 'Service' : m.type === 'INSPECTION' ? 'Inspection' : 'Cleaning'}: ${equipment.name}`,
          amount: input.cost,
          expenseDate: completedOn,
          categoryId: input.expense.categoryId !== undefined ? input.expense.categoryId : await this.maintenanceCategoryId(tx),
          // The machine's branch, else the usual default.
          branchId: equipment.branchId ?? undefined,
          vendorName: input.vendorName,
          notes: input.resolution ?? m.description,
          paid: { method: input.expense.method, reference: input.expense.reference },
        });
        expenseId = exp.id;
      }
      const row = await tx.equipmentMaintenance.update({
        where: { id },
        data: {
          status: 'DONE',
          completedOn: toDbDate(completedOn),
          completedById: ctx().userId ?? null,
          resolution: input.resolution,
          cost: input.cost ?? null,
          vendorName: input.vendorName,
          performedBy: input.performedBy,
          expenseId,
        },
        include: { equipment: { select: { id: true, name: true, branchId: true } } },
      });
      // Back in use unless asked not to, or another repair is still open.
      const otherRepairs = await tx.equipmentMaintenance.count({ where: { equipmentId: m.equipmentId, status: 'OPEN', type: 'REPAIR', id: { not: id } } });
      const data: Prisma.EquipmentUpdateInput = {};
      if (equipment.status === 'OUT_OF_ORDER' && input.backInService && !otherRepairs) data.status = 'ACTIVE';
      if (m.type === 'ROUTINE' && equipment.serviceIntervalDays) data.nextServiceDue = toDbDate(addDays(completedOn, equipment.serviceIntervalDays));
      if (Object.keys(data).length) await tx.equipment.update({ where: { id: m.equipmentId }, data });
      await this.audit.log(
        {
          action: 'equipment.maintenance_done',
          entityType: 'Equipment',
          entityId: m.equipmentId,
          summary: `Completed ${m.type.toLowerCase()} on "${equipment.name}"${input.cost ? ` (cost ${input.cost})` : ''}${data.status === 'ACTIVE' ? ' — back in use' : ''}`,
          after: { maintenanceId: id, cost: input.cost ?? null, expenseId },
        },
        tx,
      );
      return row;
    });
    return this.presentOneMaintenance(done);
  }

  async cancel(id: string, reason: string) {
    const m = await this.loadMaintenance(id);
    if (m.status !== 'OPEN') throw new AppError('MAINTENANCE_CLOSED', `This was already ${m.status === 'DONE' ? 'completed' : 'cancelled'}`, HttpStatus.CONFLICT);
    const done = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.equipmentMaintenance.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: reason }, include: { equipment: { select: { id: true, name: true, branchId: true } } } });
      // A cancelled fault report (false alarm) puts the machine back if nothing else is open.
      const others = await tx.equipmentMaintenance.count({ where: { equipmentId: m.equipmentId, status: 'OPEN', type: 'REPAIR' } });
      if (m.type === 'REPAIR' && !others) await tx.equipment.updateMany({ where: { id: m.equipmentId, status: 'OUT_OF_ORDER' }, data: { status: 'ACTIVE' } });
      await this.audit.log({ action: 'equipment.maintenance_cancelled', entityType: 'Equipment', entityId: m.equipmentId, summary: `Cancelled ${m.type.toLowerCase()} on "${m.equipment.name}"`, reason }, tx);
      return row;
    });
    return this.presentOneMaintenance(done);
  }

  /** Maintenance across all equipment (default: open items), oldest planned first. */
  async listMaintenance(q: z.infer<typeof maintenanceListQuerySchema>) {
    const where: Prisma.EquipmentMaintenanceWhereInput = {
      ...(q.status === 'all' ? {} : { status: q.status }),
      ...(q.type ? { type: q.type } : {}),
      ...(q.equipmentId ? { equipmentId: q.equipmentId } : {}),
      ...(q.branchId ? { equipment: { branchId: q.branchId } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.db.equipmentMaintenance.findMany({
        where,
        include: { equipment: { select: { id: true, name: true, branchId: true } } },
        orderBy: [{ scheduledFor: { sort: 'asc', nulls: 'first' } }, { createdAt: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.db.equipmentMaintenance.count({ where }),
    ]);
    const names = await this.names(rows.flatMap((m) => [m.reportedById, m.completedById]));
    return { items: rows.map((m) => this.presentMaintenance(m, names)), total, page: q.page, pageSize: q.pageSize };
  }
}
