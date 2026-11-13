import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { notFound } from '../common/errors';
import { config } from '../common/config';
import { ctx, currentTenant } from '../common/request-context';
import { newToken, sha256 } from '../common/crypto';
import { SaasService } from '../saas/saas.service';

/** How long a member page link works. */
export const MEMBER_LINK_DAYS = 30;

/**
 * Personal links to a member's own page (no account needed). The link text is only known when
 * made — only its hash is stored — so each message gets a fresh link; older ones keep working
 * until they expire or are revoked.
 */
@Injectable()
export class MemberLinksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly saas: SaasService,
  ) {}

  /** A new link for a member of the current gym. */
  async create(memberId: string) {
    const m = await this.prisma.db.member.findUnique({ where: { id: memberId }, select: { id: true, fullName: true, archivedAt: true, mergedIntoId: true } });
    if (!m || m.mergedIntoId) throw notFound('Member');
    const token = newToken(32);
    const expiresAt = new Date(Date.now() + MEMBER_LINK_DAYS * 86_400_000);
    await this.prisma.db.memberAccessLink.create({
      data: { tenantId: currentTenant().id, memberId, tokenHash: sha256(token), expiresAt, createdById: ctx().userId ?? null },
    });
    return { url: `${config.webOrigin}/m/${token}`, expiresAt };
  }

  /** Stops every link of a member (e.g. a phone was lost). */
  async revokeAll(memberId: string) {
    const m = await this.prisma.db.member.findUnique({ where: { id: memberId }, select: { fullName: true } });
    if (!m) throw notFound('Member');
    const { count } = await this.prisma.db.memberAccessLink.updateMany({ where: { memberId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (count) await this.audit.log({ action: 'member.page_links_revoked', entityType: 'Member', entityId: memberId, summary: `Stopped ${count} link${count === 1 ? '' : 's'} to ${m.fullName}'s page` });
    return { ok: true, revoked: count };
  }

  /** The link a token belongs to, if it still works (public, no gym session: unscoped client). */
  async resolve(token: string) {
    if (!/^[A-Za-z0-9_-]{30,64}$/.test(token)) throw new NotFoundException({ code: 'LINK_INVALID', message: 'This link is not valid' });
    const link = await this.prisma.system.memberAccessLink.findUnique({
      where: { tokenHash: sha256(token) },
      include: { tenant: { select: { id: true, name: true, currency: true, timezone: true, renewalMode: true, expiringSoonDays: true, status: true } }, member: { select: { archivedAt: true, mergedIntoId: true } } },
    });
    if (!link || link.revokedAt || link.member.mergedIntoId) throw new NotFoundException({ code: 'LINK_INVALID', message: 'This link is not valid. Ask the gym for a new one.' });
    if (link.expiresAt < new Date()) throw new NotFoundException({ code: 'LINK_EXPIRED', message: 'This link has expired. Ask the gym for a new one.' });
    if (link.tenant.status !== 'ACTIVE') throw new NotFoundException({ code: 'LINK_INVALID', message: 'This gym is not available' });
    // The member page is part of the gym's GymPin plan.
    if (!(await this.saas.hasFeature(link.tenant.id, 'member_page'))) throw new NotFoundException({ code: 'LINK_INVALID', message: 'This page is not available — please contact the gym' });
    await this.prisma.system.memberAccessLink.update({ where: { id: link.id }, data: { lastUsedAt: new Date() } });
    return link;
  }
}
