import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { SUPPORT_HOURS } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ctx } from '../common/request-context';
import { notFound } from '../common/errors';
import { applySupport, clearTenant, supportVisit } from '../common/support';

/**
 * GymPin support: a platform admin opens any gym's app in their own session, with the owner's
 * permissions (SUPPORT_PERMISSIONS) and without becoming staff. Each visit is in the gym's activity
 * log (support.entered / exited / ended), and so is everything done during it (viaSupport).
 */
@Injectable()
export class SupportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** This session opens the gym as GymPin support (leaving the gym it was in). Not a deleted gym. */
  async enter(tenantId: string, reason: string | null) {
    const c = ctx();
    const t = await this.prisma.system.tenant.findUnique({ where: { id: tenantId } });
    if (!t || t.deletedAt) throw notFound('Gym');
    const since = new Date();
    const visit = supportVisit(since, t, since)!;
    await this.prisma.system.$transaction(async (tx) => {
      await this.recordLeaving(tx);
      await tx.session.update({ where: { id: c.sessionId! }, data: { tenantId, supportSince: since } });
      await this.audit.log(
        {
          tenantId,
          viaSupport: true,
          action: 'support.entered',
          entityType: 'Tenant',
          entityId: tenantId,
          summary: visit.readOnly ? `GymPin support opened the gym (read only: it is ${t.status.toLowerCase()})` : 'GymPin support opened the gym',
          reason,
          after: { endsAt: visit.endsAt, readOnly: visit.readOnly },
        },
        tx,
      );
    });
    applySupport(c, t, visit);
  }

  /** Back to the admin console: the session leaves the gym. Outside a support visit nothing changes. */
  async exit() {
    const c = ctx();
    if (!c.support) return;
    await this.prisma.system.$transaction(async (tx) => {
      await this.recordLeaving(tx);
      await tx.session.update({ where: { id: c.sessionId! }, data: { tenantId: null, supportSince: null } });
    });
    clearTenant(c);
  }

  /** Writes support.exited when the session leaves a support visit (exit, another gym, sign-out). */
  async recordLeaving(tx?: Prisma.TransactionClient) {
    const c = ctx();
    if (!c.support || !c.tenant) return;
    await this.audit.log(
      {
        tenantId: c.tenant.id,
        viaSupport: true,
        action: 'support.exited',
        entityType: 'Tenant',
        entityId: c.tenant.id,
        summary: 'GymPin support left the gym',
        before: { since: c.support.since },
      },
      tx,
    );
  }

  /**
   * The guard found a visit that is over (time is up, they are no longer a platform admin, or the gym
   * was deleted): the session leaves the gym, recorded once even when several requests notice it.
   */
  async end(session: { id: string; tenantId: string; supportSince: Date }, why: 'time' | 'not_admin' | 'deleted') {
    const { count } = await this.prisma.system.session.updateMany({
      where: { id: session.id, supportSince: session.supportSince },
      data: { tenantId: null, supportSince: null },
    });
    // A deleted gym's activity log is gone with it.
    if (!count || why === 'deleted') return;
    await this.audit.log({
      tenantId: session.tenantId,
      viaSupport: true,
      action: 'support.ended',
      entityType: 'Tenant',
      entityId: session.tenantId,
      summary: why === 'time' ? `GymPin support visit ended after ${SUPPORT_HOURS} hours` : 'GymPin support visit ended: no longer a GymPin administrator',
      before: { since: session.supportSince },
    });
  }
}
