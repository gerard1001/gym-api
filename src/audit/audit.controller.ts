import { Controller, Get, Query } from '@nestjs/common';
import { auditListQuerySchema } from '../shared';
import { z } from 'zod';
import { RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { currentTenant } from '../common/request-context';

@Controller('audit')
export class AuditController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @RequirePermissions('audit.view')
  async list(@Query(new ZodPipe(auditListQuerySchema)) q: z.infer<typeof auditListQuerySchema>) {
    // AuditLog is not in the automatic tenant scope (tenantId is nullable), so filter explicitly.
    const where = {
      tenantId: currentTenant().id,
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.entityId ? { entityId: q.entityId } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.system.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.system.auditLog.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }
}
