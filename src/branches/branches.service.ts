import { HttpStatus, Injectable } from '@nestjs/common';
import type { Branch, BranchClosure, BranchOperatingHours } from '@prisma/client';
import type { z } from 'zod';
import type {
  branchSchema,
  closureSchema,
  closuresQuerySchema,
  operatingHoursSchema,
  updateBranchSchema,
  updateClosureSchema,
} from '../shared';
import { WEEKDAYS } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant } from '../common/request-context';
import { decimalToNumber, fromDbTime, toDbTime } from '../common/db-values';
import { toZonedIso } from '../common/tz';
import { SaasService } from '../saas/saas.service';

type BranchInput = z.infer<typeof branchSchema>;
type BranchUpdate = z.infer<typeof updateBranchSchema>;
type HoursInput = z.infer<typeof operatingHoursSchema>;
type ClosureInput = z.infer<typeof closureSchema>;
type ClosureUpdate = z.infer<typeof updateClosureSchema>;

@Injectable()
export class BranchesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly saas: SaasService,
  ) {}

  // ---------- Presenters ----------

  presentBranch(b: Branch) {
    return { ...b, latitude: decimalToNumber(b.latitude), longitude: decimalToNumber(b.longitude) };
  }

  /** Always returns 7 entries (Sunday first); days without a row have `configured: false`. */
  presentWeek(rows: BranchOperatingHours[]) {
    const byDay = new Map(rows.map((r) => [r.dayOfWeek, r]));
    return WEEKDAYS.map((day, dayOfWeek) => {
      const r = byDay.get(dayOfWeek);
      return {
        dayOfWeek,
        day,
        configured: !!r,
        isClosed: r?.isClosed ?? false,
        opensAt: fromDbTime(r?.opensAt),
        closesAt: fromDbTime(r?.closesAt),
      };
    });
  }

  /** Closure times are returned in the gym's timezone (with offset), e.g. "2026-12-25T00:00:00+02:00". */
  presentClosure(c: BranchClosure) {
    const { timezone } = currentTenant();
    return {
      id: c.id,
      branchId: c.branchId,
      name: c.name,
      startsAt: toZonedIso(c.startsAt, timezone),
      endsAt: toZonedIso(c.endsAt, timezone),
      timezone,
      reason: c.reason,
      createdAt: c.createdAt,
    };
  }

  // ---------- Branches ----------

  async list(includeInactive: boolean) {
    const branches = await this.prisma.db.branch.findMany({
      where: includeInactive ? {} : { status: 'ACTIVE' },
      include: { hours: true, _count: { select: { staff: true } } },
      orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
    });
    return branches.map(({ hours, _count, ...b }) => ({
      ...this.presentBranch(b),
      staffCount: _count.staff,
      hours: this.presentWeek(hours),
    }));
  }

  async get(id: string) {
    const branch = await this.prisma.db.branch.findUnique({ where: { id }, include: { hours: true } });
    if (!branch) throw notFound('Branch');
    const closures = await this.prisma.db.branchClosure.findMany({
      where: { branchId: id, endsAt: { gte: new Date() } },
      orderBy: { startsAt: 'asc' },
      take: 20,
    });
    const { hours, ...b } = branch;
    return { ...this.presentBranch(b), hours: this.presentWeek(hours), upcomingClosures: closures.map((c) => this.presentClosure(c)) };
  }

  /** Default branch for new records: the signed-in staff member's branch, else the gym's only active branch. */
  async defaultForStaff(): Promise<string | null> {
    const staffId = ctx().staffMembershipId;
    if (staffId) {
      const staff = await this.prisma.db.staffMembership.findUnique({ where: { id: staffId }, include: { branch: true } });
      if (staff?.branch?.status === 'ACTIVE') return staff.branch.id;
    }
    const active = await this.prisma.db.branch.findMany({ where: { status: 'ACTIVE' }, select: { id: true }, take: 2 });
    return active.length === 1 ? active[0].id : null;
  }

  /** Loads a branch of the current gym or throws. Used by other modules to validate branchId inputs. */
  async assertBranch(id: string, { mustBeActive = true } = {}) {
    const branch = await this.prisma.db.branch.findUnique({ where: { id } });
    if (!branch) throw new AppError('BRANCH_NOT_FOUND', 'Branch not found', HttpStatus.BAD_REQUEST, { fieldErrors: { branchId: 'Unknown branch' } });
    if (mustBeActive && branch.status !== 'ACTIVE') {
      throw new AppError('BRANCH_INACTIVE', `${branch.name} is inactive`, HttpStatus.BAD_REQUEST, { fieldErrors: { branchId: 'Branch is inactive' } });
    }
    return branch;
  }

  /** Branch named in the URL: 404 when it is not in the current gym. */
  private async loadBranch(id: string) {
    const branch = await this.prisma.db.branch.findUnique({ where: { id } });
    if (!branch) throw notFound('Branch');
    return branch;
  }

  async create(input: BranchInput) {
    await this.saas.assertCanAdd('branches');
    await this.assertUniqueName(input.name);
    return this.prisma.db.$transaction(async (tx) => {
      const b = await tx.branch.create({ data: { ...input, tenantId: currentTenant().id } });
      await this.audit.log({ action: 'branch.created', entityType: 'Branch', entityId: b.id, summary: `Created branch "${b.name}"`, after: input }, tx);
      return this.presentBranch(b);
    });
  }

  async update(id: string, input: BranchUpdate) {
    const branch = await this.prisma.db.branch.findUnique({ where: { id } });
    if (!branch) throw notFound('Branch');
    if (input.name && input.name.toLowerCase() !== branch.name.toLowerCase()) await this.assertUniqueName(input.name, id);
    if (input.status === 'INACTIVE' && branch.status === 'ACTIVE') {
      const otherActive = await this.prisma.db.branch.count({ where: { status: 'ACTIVE', id: { not: id } } });
      if (!otherActive) throw new AppError('LAST_BRANCH', 'A gym needs at least one active branch', HttpStatus.CONFLICT);
    }
    const { before, after, changed } = diff(this.presentBranch(branch), input);
    if (!changed.length) return this.presentBranch(branch);
    return this.prisma.db.$transaction(async (tx) => {
      const b = await tx.branch.update({ where: { id }, data: input });
      await this.audit.log(
        { action: 'branch.updated', entityType: 'Branch', entityId: id, summary: `Updated branch "${b.name}" (${changed.join(', ')})`, before, after },
        tx,
      );
      return this.presentBranch(b);
    });
  }

  private async assertUniqueName(name: string, excludeId?: string) {
    const clash = await this.prisma.db.branch.findFirst({
      where: { name: { equals: name, mode: 'insensitive' }, ...(excludeId ? { id: { not: excludeId } } : {}) },
    });
    if (clash) {
      throw new AppError('DUPLICATE_BRANCH', `A branch named "${clash.name}" already exists`, HttpStatus.CONFLICT, {
        fieldErrors: { name: 'Name already used' },
      });
    }
  }

  // ---------- Operating hours ----------

  async getHours(branchId: string) {
    await this.loadBranch(branchId);
    return this.presentWeek(await this.prisma.db.branchOperatingHours.findMany({ where: { branchId } }));
  }

  /** Replaces the full week in one transaction. */
  async replaceHours(branchId: string, input: HoursInput) {
    const branch = await this.loadBranch(branchId);
    const tenantId = currentTenant().id;
    const before = this.presentWeek(await this.prisma.db.branchOperatingHours.findMany({ where: { branchId } }));
    return this.prisma.db.$transaction(async (tx) => {
      await tx.branchOperatingHours.deleteMany({ where: { branchId } });
      if (input.days.length) {
        await tx.branchOperatingHours.createMany({
          data: input.days.map((d) => ({
            tenantId,
            branchId,
            dayOfWeek: d.dayOfWeek,
            isClosed: d.isClosed,
            opensAt: d.isClosed ? null : toDbTime(d.opensAt),
            closesAt: d.isClosed ? null : toDbTime(d.closesAt),
          })),
        });
      }
      const rows = await tx.branchOperatingHours.findMany({ where: { branchId } });
      const after = this.presentWeek(rows);
      await this.audit.log(
        { action: 'branch.hours_changed', entityType: 'Branch', entityId: branchId, summary: `Updated opening hours for "${branch.name}"`, before, after },
        tx,
      );
      return after;
    });
  }

  // ---------- Closures ----------

  async listClosures(branchId: string, query: z.infer<typeof closuresQuerySchema>) {
    await this.loadBranch(branchId);
    const from = query.from === 'all' ? undefined : new Date(query.from ?? Date.now());
    const rows = await this.prisma.db.branchClosure.findMany({
      where: { branchId, ...(from ? { endsAt: { gte: from } } : {}) },
      orderBy: { startsAt: 'asc' },
    });
    return rows.map((c) => this.presentClosure(c));
  }

  async createClosure(branchId: string, input: ClosureInput) {
    const branch = await this.loadBranch(branchId);
    return this.prisma.db.$transaction(async (tx) => {
      const c = await tx.branchClosure.create({
        data: {
          tenantId: currentTenant().id,
          branchId,
          name: input.name,
          startsAt: new Date(input.startsAt),
          endsAt: new Date(input.endsAt),
          reason: input.reason,
        },
      });
      await this.audit.log(
        { action: 'branch.closure_created', entityType: 'BranchClosure', entityId: c.id, summary: `Added closure "${c.name}" for "${branch.name}"`, after: input },
        tx,
      );
      return this.presentClosure(c);
    });
  }

  private async loadClosure(branchId: string, id: string) {
    const c = await this.prisma.db.branchClosure.findUnique({ where: { id } });
    if (!c || c.branchId !== branchId) throw notFound('Closure');
    return c;
  }

  async updateClosure(branchId: string, id: string, input: ClosureUpdate) {
    const c = await this.loadClosure(branchId, id);
    const startsAt = input.startsAt ? new Date(input.startsAt) : c.startsAt;
    const endsAt = input.endsAt ? new Date(input.endsAt) : c.endsAt;
    if (endsAt <= startsAt) {
      throw new AppError('VALIDATION_FAILED', 'End must be after start', HttpStatus.BAD_REQUEST, { fieldErrors: { endsAt: 'End must be after start' } });
    }
    const data = { ...input, startsAt, endsAt };
    const { before, after, changed } = diff(c, data);
    if (!changed.length) return this.presentClosure(c);
    return this.prisma.db.$transaction(async (tx) => {
      const u = await tx.branchClosure.update({ where: { id }, data });
      await this.audit.log(
        { action: 'branch.closure_updated', entityType: 'BranchClosure', entityId: id, summary: `Updated closure "${u.name}"`, before, after },
        tx,
      );
      return this.presentClosure(u);
    });
  }

  async deleteClosure(branchId: string, id: string) {
    const c = await this.loadClosure(branchId, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.branchClosure.delete({ where: { id } });
      await this.audit.log(
        { action: 'branch.closure_deleted', entityType: 'BranchClosure', entityId: id, summary: `Removed closure "${c.name}"`, before: this.presentClosure(c) },
        tx,
      );
    });
  }
}
