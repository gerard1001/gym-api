import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query } from '@nestjs/common';
import { z as zod } from 'zod';
import type { z } from 'zod';
import { adminUpdateTenantSchema } from '../shared';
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
  ) {}

  @Get('stats')
  async stats() {
    const db = this.prisma.system;
    const since30 = new Date(Date.now() - 30 * 86_400_000);
    const [byStatus, members, newGyms, payments30, staff] = await Promise.all([
      db.tenant.groupBy({ by: ['status'], _count: { _all: true } }),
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

  @Get('tenants')
  async tenants() {
    const tenants = await this.prisma.system.tenant.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { members: true, staff: true, payments: true } },
        staff: { where: { role: 'OWNER' }, include: { user: { select: { fullName: true, email: true } } }, take: 1 },
      },
    });
    return tenants.map((t) => ({
      id: t.id,
      name: t.name,
      email: t.email,
      phone: t.phone,
      currency: t.currency,
      timezone: t.timezone,
      status: t.status,
      statusReason: t.statusReason,
      createdAt: t.createdAt,
      owner: t.staff.at(0)?.user ?? null,
      counts: t._count,
    }));
  }

  @Patch('tenants/:id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(adminUpdateTenantSchema)) body: z.infer<typeof adminUpdateTenantSchema>) {
    const tenant = await this.prisma.system.tenant.findUnique({ where: { id } });
    if (!tenant) throw notFound('Gym');
    return this.prisma.system.$transaction(async (tx) => {
      const updated = await tx.tenant.update({ where: { id }, data: { status: body.status, statusReason: body.reason } });
      await this.audit.log(
        {
          tenantId: id,
          action: 'tenant.status_changed',
          entityType: 'Tenant',
          entityId: id,
          summary: `Platform admin changed gym status ${tenant.status} → ${body.status}`,
          before: { status: tenant.status },
          after: { status: body.status },
          reason: body.reason,
        },
        tx,
      );
      return { id: updated.id, status: updated.status };
    });
  }

  @Get('messages')
  async messages(@Query('status') status?: string) {
    const where = status === 'NEW' || status === 'HANDLED' ? { status: status as 'NEW' | 'HANDLED' } : {};
    const [items, unread] = await Promise.all([
      this.prisma.system.contactMessage.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200 }),
      this.prisma.system.contactMessage.count({ where: { status: 'NEW' } }),
    ]);
    return { items, unread };
  }

  @Patch('messages/:id')
  async updateMessage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(zod.object({ status: zod.enum(['NEW', 'HANDLED']) }))) body: { status: 'NEW' | 'HANDLED' },
  ) {
    return this.prisma.system.contactMessage.update({
      where: { id },
      data: { status: body.status, handledAt: body.status === 'HANDLED' ? new Date() : null },
    });
  }
}
