import { HttpStatus, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppError, notFound } from '../common/errors';
import { ctx, currentTenant } from '../common/request-context';
import { newToken, sha256 } from '../common/crypto';
import QRCode from 'qrcode';
import { MessagingService } from '../messaging/messaging.service';

/**
 * A member's QR code for check-in (printed card or shown on a phone). The code itself is shown
 * only when it is made; only its hash is stored. Making a new one replaces the old one, so a lost
 * card is fixed by issuing again; revoking leaves the member without a code.
 */
@Injectable()
export class MemberQrService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly messaging: MessagingService,
  ) {}

  private async member(memberId: string) {
    const m = await this.prisma.db.member.findUnique({ where: { id: memberId }, select: { id: true, fullName: true, memberNumber: true, archivedAt: true, mergedIntoId: true } });
    if (!m) throw notFound('Member');
    if (m.mergedIntoId) throw new AppError('MEMBER_MERGED', 'This record was merged into another member');
    return m;
  }

  /** Whether the member has a live code (never the code itself). */
  async get(memberId: string) {
    await this.member(memberId);
    const code = await this.prisma.db.memberQrCode.findFirst({ where: { memberId, revokedAt: null } });
    return { active: !!code, issuedAt: code?.issuedAt ?? null, lastUsedAt: code?.lastUsedAt ?? null };
  }

  async issue(memberId: string) {
    const m = await this.member(memberId);
    if (m.archivedAt) throw new AppError('MEMBER_ARCHIVED', 'Restore this member before giving them a QR code', HttpStatus.CONFLICT);
    const token = `GD1-${newToken(24)}`;
    const code = await this.prisma.db.$transaction(async (tx) => {
      const replaced = await tx.memberQrCode.updateMany({ where: { memberId, revokedAt: null }, data: { revokedAt: new Date() } });
      const row = await tx.memberQrCode.create({
        data: { tenantId: currentTenant().id, memberId, tokenHash: sha256(token), issuedById: ctx().userId ?? null },
      });
      await this.audit.log(
        {
          action: 'member.qr_issued',
          entityType: 'Member',
          entityId: memberId,
          summary: `${replaced.count ? 'Replaced' : 'Issued'} the check-in QR code of ${m.fullName}`,
        },
        tx,
      );
      return row;
    });
    return {
      /** Put this text in the QR image. Shown only now: issue again to reprint. */
      qr: token,
      member: { id: m.id, fullName: m.fullName, memberNumber: m.memberNumber },
      issuedAt: code.issuedAt,
    };
  }

  /**
   * Sends the member a NEW check-in code as an image on WhatsApp (the old one stops working).
   * Everything that could stop the message is checked first, so a card is never replaced for
   * nothing. If WhatsApp itself rejects it (not on WhatsApp…), the new code is returned to print.
   */
  async sendByWhatsApp(memberId: string) {
    await this.messaging.assertCanMessage(memberId, 'WHATSAPP', 'UTILITY');
    if (!this.messaging.canSendMedia) {
      throw new AppError('MEDIA_NEEDS_PUBLIC_URL', 'Sending images needs PUBLIC_API_URL so WhatsApp can fetch them', HttpStatus.CONFLICT);
    }
    const issued = await this.issue(memberId);
    const png = await QRCode.toBuffer(issued.qr, { type: 'png', width: 600, margin: 2, errorCorrectionLevel: 'M' });
    const mediaUrl = await this.messaging.storeMedia(png, 'image/png');
    const gym = currentTenant().name;
    const first = issued.member.fullName.split(/\s+/)[0];
    const message = await this.messaging.sendChecked(
      memberId,
      { channel: 'WHATSAPP', mediaUrl, body: `Hi ${first}, here is your check-in code for ${gym} (${issued.member.memberNumber}). Show it at the door. It replaces any older card.` },
      'qr-code',
    );
    return { message, qr: issued };
  }

  async revoke(memberId: string) {
    const m = await this.member(memberId);
    const { count } = await this.prisma.db.memberQrCode.updateMany({ where: { memberId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (count) {
      await this.audit.log({ action: 'member.qr_revoked', entityType: 'Member', entityId: memberId, summary: `Revoked the check-in QR code of ${m.fullName}` });
    }
    return { ok: true, revoked: count > 0 };
  }
}
