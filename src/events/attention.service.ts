import { Injectable } from '@nestjs/common';
import { addDays } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { ctx, gymToday, hasPermission } from '../common/request-context';
import { toDbDate } from '../common/db-dates';

const NIL = '00000000-0000-0000-0000-000000000000';
const OPEN_TASK = { in: ['TODO', 'IN_PROGRESS', 'BLOCKED'] as ('TODO' | 'IN_PROGRESS' | 'BLOCKED')[] };

/**
 * Counts for the sidebar badges. Each part is null when the caller cannot act on it, so the
 * frontend shows a badge only where the person can do something.
 */
@Injectable()
export class AttentionService {
  constructor(private readonly prisma: PrismaService) {}

  async get() {
    const db = this.prisma.db;
    const today = toDbDate(gymToday());
    const c = ctx();
    const canRecord = hasPermission('payments.record');
    const canRefund = hasPermission('payments.reverse');
    const canInvoices = hasPermission('payments.view');
    const canEquipment = hasPermission('equipment.report');
    // Everyone has their own tasks; managers see all.
    const mine = hasPermission('tasks.manage') ? {} : { OR: [{ assignedToId: c.staffMembershipId ?? NIL }, { createdById: c.userId ?? NIL }] };
    const unpaid = { status: { in: ['ISSUED', 'PARTIALLY_PAID'] as ('ISSUED' | 'PARTIALLY_PAID')[] }, dueDate: { lt: today } };

    const [claims, refunds, overdueTasks, dueToday, invoices, outOfOrder] = await Promise.all([
      canRecord ? db.paymentClaim.aggregate({ where: { status: 'PENDING' }, _sum: { amount: true }, _count: { _all: true } }) : null,
      canRefund ? db.paymentRefund.aggregate({ where: { status: 'REQUESTED' }, _sum: { amount: true }, _count: { _all: true } }) : null,
      db.task.count({ where: { ...mine, status: OPEN_TASK, dueDate: { lt: today } } }),
      db.task.count({ where: { ...mine, status: OPEN_TASK, dueDate: { gte: today, lt: toDbDate(addDays(gymToday(), 1)) } } }),
      canInvoices ? db.invoice.aggregate({ where: unpaid, _sum: { total: true, amountPaid: true }, _count: { _all: true } }) : null,
      canEquipment ? db.equipment.count({ where: { status: 'OUT_OF_ORDER' } }) : null,
    ]);
    return {
      /** "I paid" from the member page, waiting (payments.record). */
      paymentsToConfirm: claims ? { count: claims._count._all, amount: claims._sum.amount ?? 0 } : null,
      /** Refunds waiting for approval (payments.reverse). */
      refundRequests: refunds ? { count: refunds._count._all, amount: refunds._sum.amount ?? 0 } : null,
      /** Open tasks past their due date / due today: the caller's own, or all for tasks.manage. */
      tasks: { overdue: overdueTasks, dueToday },
      /** Invoices past their due date (amount = still due) (payments.view). */
      overdueInvoices: invoices ? { count: invoices._count._all, amount: (invoices._sum.total ?? 0) - (invoices._sum.amountPaid ?? 0) } : null,
      /** Machines out of order (equipment.report). */
      equipmentOutOfOrder: outOfOrder,
    };
  }
}
