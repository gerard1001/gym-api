import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { z as zod } from 'zod';
import type { z } from 'zod';
import { adminScheduleDeletionSchema, adminTenantListQuerySchema, adminUpdateTenantSchema, type ContactTopic } from '../shared';
import { GymLifecycleService } from './gym-lifecycle.service';
import { PlatformAdminOnly } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { notFound } from '../common/errors';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

/** Platform administration: cross-tenant by design, so it uses the unscoped client. */
@Controller('admin')
@PlatformAdminOnly()
export class AdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly lifecycle: GymLifecycleService,
  ) {}

  @Get('stats')
  async stats() {
    const db = this.prisma.system;
    const since30 = new Date(Date.now() - 30 * 86_400_000);
    const [byStatus, members, newGyms, payments30, staff] = await Promise.all([
      db.tenant.groupBy({ by: ['status'], where: { deletedAt: null }, _count: { _all: true } }),
      db.member.count({ where: { archivedAt: null } }),
      db.tenant.count({ where: { createdAt: { gte: since30 } } }),
      db.payment.count({ where: { createdAt: { gte: since30 }, status: 'COMPLETED' } }),
      db.staffMembership.count({ where: { status: 'ACTIVE' } }),
    ]);
    return {
      gyms: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
      newGymsLast30Days: newGyms,
      members,
      staff,
      paymentsLast30Days: payments30,
    };
  }

  /** ?status=all|ACTIVE|SUSPENDED|DEACTIVATED|planned (a stop is planned)|deleting (deletion scheduled)|deleted */
  @Get('tenants')
  async tenants(@Query(new ZodPipe(adminTenantListQuerySchema)) q: z.infer<typeof adminTenantListQuerySchema>) {
    const where: Prisma.TenantWhereInput =
      q.status === 'all'
        ? {}
        : q.status === 'planned'
          ? { deletedAt: null, pendingStatus: { not: null } }
          : q.status === 'deleting'
            ? { deletedAt: null, deleteAt: { not: null } }
            : q.status === 'deleted'
              ? { deletedAt: { not: null } }
              : { deletedAt: null, status: q.status };
    const tenants = await this.prisma.system.tenant.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { members: true, staff: true, payments: true } },
        staff: { where: { role: 'OWNER' }, include: { user: { select: { fullName: true, email: true } } }, take: 1 },
      },
    });
    return tenants.map((t) => ({
      ...this.lifecycle.present(t),
      email: t.email,
      phone: t.phone,
      currency: t.currency,
      timezone: t.timezone,
      createdAt: t.createdAt,
      owner: t.staff.at(0)?.user ?? null,
      counts: t._count,
    }));
  }

  /** Stop / archive now or on a date, or restore (see adminUpdateTenantSchema). */
  @Patch('tenants/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(adminUpdateTenantSchema)) body: z.infer<typeof adminUpdateTenantSchema>) {
    return this.lifecycle.changeStatus(id, body);
  }

  /** Cancel a planned stop / archive. */
  @Delete('tenants/:id/planned-status')
  cancelPlanned(@Param('id', ParseUUIDPipe) id: string) {
    return this.lifecycle.cancelPending(id);
  }

  /** Schedule permanent deletion (archived gyms only), 30 days from now. */
  @Post('tenants/:id/deletion')
  @HttpCode(200)
  scheduleDeletion(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(adminScheduleDeletionSchema)) body: z.infer<typeof adminScheduleDeletionSchema>) {
    return this.lifecycle.scheduleDeletion(id, body);
  }

  @Delete('tenants/:id/deletion')
  cancelDeletion(@Param('id', ParseUUIDPipe) id: string) {
    return this.lifecycle.cancelDeletion(id);
  }

  @Get('messages')
  async messages(@Query('status') status?: string) {
    const where = status === 'NEW' || status === 'HANDLED' ? { status: status as 'NEW' | 'HANDLED' } : {};
    const [items, unread] = await Promise.all([
      this.prisma.system.contactMessage.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200, omit: { ip: true } }),
      this.prisma.system.contactMessage.count({ where: { status: 'NEW' } }),
    ]);
    return { items: items.map((m) => ({ ...m, topic: m.topic as ContactTopic })), unread };
  }

  @Patch('messages/:id')
  async updateMessage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(zod.object({ status: zod.enum(['NEW', 'HANDLED']) }))) body: { status: 'NEW' | 'HANDLED' },
  ) {
    const m = await this.prisma.system.contactMessage.findUnique({ where: { id }, select: { id: true } });
    if (!m) throw notFound('Message');
    const u = await this.prisma.system.contactMessage.update({
      where: { id },
      data: { status: body.status, handledAt: body.status === 'HANDLED' ? new Date() : null },
      omit: { ip: true },
    });
    return { ...u, topic: u.topic as ContactTopic };
  }
}
