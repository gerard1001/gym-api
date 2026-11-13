import { ForbiddenException, HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma, Task } from '@prisma/client';
import type { z } from 'zod';
import {
  addDays,
  addMonths,
  type CalendarDate,
  type completeTaskSchema,
  type createTaskSchema,
  type TaskRepeat,
  type taskListQuerySchema,
  type updateTaskSchema,
} from '../shared';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';
import { AuditService, diff } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant, gymToday, hasPermission } from '../common/request-context';
import { fromDbDate, toDbDate } from '../common/db-dates';
import { BranchesService } from '../branches/branches.service';

const NIL = '00000000-0000-0000-0000-000000000000';
const OPEN = ['TODO', 'IN_PROGRESS', 'BLOCKED'] as const;

const INCLUDE = {
  assignedTo: { include: { user: { select: { fullName: true } } } },
  member: { select: { id: true, fullName: true, memberNumber: true } },
  equipment: { select: { id: true, name: true } },
} as const;
type TaskRow = Prisma.TaskGetPayload<{ include: typeof INCLUDE }>;

function nextDue(due: CalendarDate, repeat: TaskRepeat, today: CalendarDate): CalendarDate {
  const step = (d: CalendarDate) => (repeat === 'DAILY' ? addDays(d, 1) : repeat === 'WEEKLY' ? addDays(d, 7) : addMonths(d, 1));
  let next = step(due);
  // Completed late: the next one is the first on or after today.
  while (next < today) next = step(next);
  return next;
}

/**
 * Staff to-dos. Everyone works on their own tasks (assigned to them or created by them) and may
 * create tasks for themselves; tasks.manage assigns to others and sees all. Repeating tasks
 * create the next one when completed.
 */
@Injectable()
export class TasksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly branches: BranchesService,
  ) {}

  private get manager() {
    return hasPermission('tasks.manage');
  }
  private get me() {
    return { userId: ctx().userId ?? NIL, staffId: ctx().staffMembershipId ?? NIL };
  }

  /** Tasks the viewer may see. */
  private visible(): Prisma.TaskWhereInput {
    if (this.manager) return {};
    const { userId, staffId } = this.me;
    return { OR: [{ assignedToId: staffId }, { createdById: userId }] };
  }

  private async names(ids: (string | null)[]) {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const users = unique.length ? await this.prisma.system.user.findMany({ where: { id: { in: unique } }, select: { id: true, fullName: true } }) : [];
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  private present(t: TaskRow, names: Map<string, string>) {
    const today = gymToday();
    const due = fromDbDate(t.dueDate);
    const { userId, staffId } = this.me;
    const assignee = t.assignedToId === staffId;
    const creator = t.createdById === userId;
    const open = (OPEN as readonly string[]).includes(t.status);
    return {
      id: t.id,
      title: t.title,
      description: t.description,
      status: t.status,
      priority: t.priority,
      dueDate: due,
      /** Open and due before today. */
      overdue: open && !!due && due < today,
      dueToday: open && due === today,
      repeat: t.repeat,
      assignedTo: t.assignedTo ? { id: t.assignedTo.id, name: t.assignedTo.user.fullName } : null,
      createdBy: t.createdById ? (names.get(t.createdById) ?? null) : null,
      branchId: t.branchId,
      member: t.member,
      equipment: t.equipment,
      blockedReason: t.blockedReason,
      completedAt: t.completedAt,
      completedBy: t.completedById ? (names.get(t.completedById) ?? null) : null,
      completionNote: t.completionNote,
      cancelReason: t.cancelReason,
      previousTaskId: t.previousTaskId,
      isMine: assignee,
      /** What the viewer may do now. */
      can: {
        edit: (this.manager || creator) && t.status !== 'CANCELLED',
        changeStatus: (this.manager || creator || assignee) && t.status !== 'CANCELLED',
        complete: (this.manager || creator || assignee) && open,
        cancel: (this.manager || creator) && open,
      },
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    };
  }

  private async presentOne(t: TaskRow) {
    return this.present(t, await this.names([t.createdById, t.completedById]));
  }

  private async load(id: string) {
    const t = await this.prisma.db.task.findFirst({ where: { id, ...this.visible() }, include: INCLUDE });
    if (!t) throw notFound('Task');
    return t;
  }

  /** Checks links and who the task may be assigned to. */
  private async checkLinks(input: { assignedToId?: string | null; memberId?: string | null; equipmentId?: string | null; branchId?: string | null }) {
    const { staffId } = this.me;
    if (input.assignedToId !== undefined && input.assignedToId !== staffId && !this.manager) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You can only assign tasks to yourself' });
    }
    if (input.assignedToId) {
      const s = await this.prisma.db.staffMembership.findUnique({ where: { id: input.assignedToId } });
      if (!s || s.status !== 'ACTIVE') throw new AppError('STAFF_NOT_FOUND', 'Choose an active staff member', HttpStatus.BAD_REQUEST, { fieldErrors: { assignedToId: 'Unknown staff member' } });
    }
    if (input.memberId && !(await this.prisma.db.member.findUnique({ where: { id: input.memberId }, select: { id: true } }))) {
      throw new AppError('MEMBER_NOT_FOUND', 'Member not found', HttpStatus.BAD_REQUEST, { fieldErrors: { memberId: 'Unknown member' } });
    }
    if (input.equipmentId && !(await this.prisma.db.equipment.findUnique({ where: { id: input.equipmentId }, select: { id: true } }))) {
      throw new AppError('EQUIPMENT_NOT_FOUND', 'Equipment not found', HttpStatus.BAD_REQUEST, { fieldErrors: { equipmentId: 'Unknown equipment' } });
    }
    if (input.branchId) await this.branches.assertBranch(input.branchId);
  }

  async create(input: z.infer<typeof createTaskSchema>) {
    await this.checkLinks(input);
    const { staffId, userId } = this.me;
    const assignedToId = input.assignedToId !== undefined ? input.assignedToId : staffId === NIL ? null : staffId;
    const branchId = input.branchId !== undefined ? input.branchId : await this.branches.defaultForStaff();
    const t = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.task.create({
        data: {
          tenantId: currentTenant().id,
          title: input.title,
          description: input.description,
          assignedToId,
          createdById: userId === NIL ? null : userId,
          priority: input.priority,
          dueDate: input.dueDate ? toDbDate(input.dueDate) : null,
          repeat: input.repeat,
          branchId,
          memberId: input.memberId ?? null,
          equipmentId: input.equipmentId ?? null,
        },
        include: INCLUDE,
      });
      await this.audit.log(
        { action: 'task.created', entityType: 'Task', entityId: row.id, summary: `Created task "${row.title}"${row.assignedTo ? ` for ${row.assignedTo.user.fullName}` : ''}` },
        tx,
      );
      return row;
    });
    return this.presentOne(t);
  }

  async get(id: string) {
    return this.presentOne(await this.load(id));
  }

  async update(id: string, input: z.infer<typeof updateTaskSchema>) {
    const t = await this.load(id);
    if (t.status === 'CANCELLED') throw new AppError('TASK_CANCELLED', 'This task was cancelled', HttpStatus.CONFLICT);
    const { userId, staffId } = this.me;
    const editor = this.manager || t.createdById === userId;
    const assignee = t.assignedToId === staffId;
    const { status, blockedReason, ...fields } = input;
    const editsFields = Object.keys(fields).length > 0;
    if (editsFields && !editor) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only the person who created the task or a manager can change it' });
    if (status !== undefined && !editor && !assignee) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You cannot change this task' });
    if (fields.assignedToId !== undefined && fields.assignedToId !== t.assignedToId) await this.checkLinks({ assignedToId: fields.assignedToId });
    await this.checkLinks({ memberId: fields.memberId, equipmentId: fields.equipmentId, branchId: fields.branchId });
    const repeat = fields.repeat ?? t.repeat;
    const due = fields.dueDate !== undefined ? fields.dueDate : fromDbDate(t.dueDate);
    if (repeat !== 'NONE' && !due) throw new AppError('VALIDATION_FAILED', 'A repeating task needs a due date', 400, { fieldErrors: { dueDate: 'Required for a repeating task' } });

    const data: Prisma.TaskUncheckedUpdateInput = {
      ...fields,
      ...(fields.dueDate !== undefined ? { dueDate: fields.dueDate ? toDbDate(fields.dueDate) : null } : {}),
    };
    if (status) {
      data.status = status;
      data.blockedReason = status === 'BLOCKED' ? (blockedReason ?? t.blockedReason) : null;
      // Reopening a completed task.
      if (t.status === 'COMPLETED') Object.assign(data, { completedAt: null, completedById: null, completionNote: null });
    } else if (blockedReason !== undefined) data.blockedReason = blockedReason;
    const { before, after, changed } = diff({ ...t, dueDate: fromDbDate(t.dueDate) }, input as Record<string, unknown>);
    if (!changed.length) return this.presentOne(t);
    const u = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.task.update({ where: { id }, data, include: INCLUDE });
      await this.audit.log({ action: 'task.updated', entityType: 'Task', entityId: id, summary: `Updated task "${row.title}" (${changed.join(', ')})`, before, after }, tx);
      return row;
    });
    return this.presentOne(u);
  }

  /** Done. A repeating task creates the next one (once), due on the next day / week / month on or after today. */
  async complete(id: string, input: z.infer<typeof completeTaskSchema>) {
    const t = await this.load(id);
    if (!(OPEN as readonly string[]).includes(t.status)) throw new AppError('TASK_CLOSED', `This task is already ${t.status.toLowerCase()}`, HttpStatus.CONFLICT);
    const { userId, staffId } = this.me;
    if (!this.manager && t.createdById !== userId && t.assignedToId !== staffId) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You cannot complete this task' });
    const today = gymToday();
    const done = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.task.update({
        where: { id },
        data: { status: 'COMPLETED', completedAt: new Date(), completedById: userId === NIL ? null : userId, completionNote: input.note, blockedReason: null },
        include: INCLUDE,
      });
      const next = await this.repeatNext(tx, row, today);
      await this.audit.log(
        { action: 'task.completed', entityType: 'Task', entityId: id, summary: `Completed task "${row.title}"${next ? ` (next due ${fromDbDate(next.dueDate)})` : ''}` },
        tx,
      );
      return { row, next };
    });
    return { task: await this.presentOne(done.row), next: done.next ? await this.presentOne(done.next) : null };
  }

  private async repeatNext(tx: ScopedTx, t: Task, today: CalendarDate) {
    if (t.repeat === 'NONE' || !t.dueDate) return null;
    if (await tx.task.findUnique({ where: { previousTaskId: t.id } })) return null; // reopened and completed again
    return tx.task.create({
      data: {
        tenantId: t.tenantId,
        title: t.title,
        description: t.description,
        assignedToId: t.assignedToId,
        createdById: t.createdById,
        priority: t.priority,
        dueDate: toDbDate(nextDue(fromDbDate(t.dueDate)!, t.repeat, today)),
        repeat: t.repeat,
        branchId: t.branchId,
        memberId: t.memberId,
        equipmentId: t.equipmentId,
        previousTaskId: t.id,
      },
      include: INCLUDE,
    });
  }

  /** Cancels it (and stops a repeating series). */
  async cancel(id: string, reason: string) {
    const t = await this.load(id);
    if (!(OPEN as readonly string[]).includes(t.status)) throw new AppError('TASK_CLOSED', `This task is already ${t.status.toLowerCase()}`, HttpStatus.CONFLICT);
    if (!this.manager && t.createdById !== this.me.userId) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only the person who created the task or a manager can cancel it' });
    const u = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.task.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: reason }, include: INCLUDE });
      await this.audit.log({ action: 'task.cancelled', entityType: 'Task', entityId: id, summary: `Cancelled task "${row.title}"`, reason }, tx);
      return row;
    });
    return this.presentOne(u);
  }

  async list(q: z.infer<typeof taskListQuerySchema>) {
    const today = toDbDate(gymToday());
    const { staffId } = this.me;
    const assigned =
      q.assignedTo === 'me' ? { assignedToId: staffId } : q.assignedTo === 'unassigned' ? { assignedToId: null } : q.assignedTo ? { assignedToId: q.assignedTo } : {};
    const due =
      q.due === 'overdue'
        ? { dueDate: { lt: today } }
        : q.due === 'today'
          ? { dueDate: today }
          : q.due === 'week'
            ? { dueDate: { gte: today, lte: toDbDate(addDays(gymToday(), 6)) } }
            : q.due === 'none'
              ? { dueDate: null }
              : {};
    const base: Prisma.TaskWhereInput = {
      AND: [
        this.visible(),
        assigned,
        due,
        q.priority ? { priority: q.priority } : {},
        q.memberId ? { memberId: q.memberId } : {},
        q.equipmentId ? { equipmentId: q.equipmentId } : {},
        q.branchId ? { branchId: q.branchId } : {},
        q.q ? { OR: [{ title: { contains: q.q, mode: 'insensitive' } }, { description: { contains: q.q, mode: 'insensitive' } }] } : {},
      ],
    };
    const where: Prisma.TaskWhereInput = {
      AND: [base, q.status === 'all' ? {} : q.status === 'open' ? { status: { in: [...OPEN] } } : { status: q.status }],
    };
    const PRIORITY_ORDER = { URGENT: 0, HIGH: 1, NORMAL: 2, LOW: 3 } as const;
    const [rows, total, open, overdue, dueToday] = await Promise.all([
      this.prisma.db.task.findMany({ where, include: INCLUDE, orderBy: [{ dueDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.db.task.count({ where }),
      this.prisma.db.task.count({ where: { AND: [this.visible(), { status: { in: [...OPEN] } }] } }),
      this.prisma.db.task.count({ where: { AND: [this.visible(), { status: { in: [...OPEN] }, dueDate: { lt: today } }] } }),
      this.prisma.db.task.count({ where: { AND: [this.visible(), { status: { in: [...OPEN] }, dueDate: today }] } }),
    ]);
    // Same due day: most urgent first.
    rows.sort((a, b) => {
      const da = a.dueDate?.getTime() ?? Infinity;
      const db = b.dueDate?.getTime() ?? Infinity;
      return da !== db ? da - db : PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
    });
    const names = await this.names(rows.flatMap((t) => [t.createdById, t.completedById]));
    return {
      items: rows.map((t) => this.present(t, names)),
      total,
      page: q.page,
      pageSize: q.pageSize,
      /** Open tasks the viewer can see, whatever the filters. */
      counts: { open, overdue, dueToday },
    };
  }
}
