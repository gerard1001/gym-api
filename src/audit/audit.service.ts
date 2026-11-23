import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, type ScopedTx } from '../prisma/prisma.service';
import { ctx, SUPPORT_SUFFIX } from '../common/request-context';
import { topicsForAction } from '../shared';
import { EventsService } from '../events/events.service';

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId?: string | null;
  summary: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  /** Override the tenant (platform admin actions on a gym). Defaults to the current gym. */
  tenantId?: string | null;
  /** Mark it as done by GymPin support. Default: during a support visit, for entries on that gym. */
  viaSupport?: boolean;
}

@Injectable()
export class AuditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
  ) {}

  /** Write an audit record — pass the transaction so the record commits with the change. */
  async log(entry: AuditEntry, tx?: ScopedTx | Prisma.TransactionClient) {
    const c = ctx();
    const client = (tx ?? this.prisma.system) as Prisma.TransactionClient;
    const tenantId = entry.tenantId !== undefined ? entry.tenantId : (c.tenant?.id ?? null);
    const viaSupport = entry.viaSupport ?? (!!c.support && tenantId !== null && tenantId === c.tenant?.id);
    await client.auditLog.create({
      data: {
        tenantId,
        actorUserId: c.userId ?? null,
        actorName: c.userName ? c.userName + (viaSupport ? SUPPORT_SUFFIX : '') : null,
        viaSupport,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        summary: entry.summary,
        before: toJson(entry.before),
        after: toJson(entry.after),
        reason: entry.reason ?? null,
        ip: c.ip ?? null,
      },
    });
    // Open staff screens refetch (sent when the transaction commits).
    await this.events.publish(tenantId, topicsForAction(entry.action), tx);
  }
}

function toJson(v: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  if (v === undefined || v === null) return Prisma.JsonNull;
  return JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
}

/** Only the fields that changed, for compact before/after audit records. */
export function diff<T extends Record<string, any>>(before: T, after: Partial<T>) {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const key of Object.keys(after)) {
    const x = normalize(before[key]);
    const y = normalize(after[key]);
    if (JSON.stringify(x) !== JSON.stringify(y)) {
      b[key] = x;
      a[key] = y;
    }
  }
  return { before: b, after: a, changed: Object.keys(a) };
}

function normalize(v: unknown) {
  if (v instanceof Date) return v.toISOString();
  return v ?? null;
}
