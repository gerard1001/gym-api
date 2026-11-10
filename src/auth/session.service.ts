import { Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { config } from '../common/config';
import { newToken, sha256 } from '../common/crypto';

@Injectable()
export class SessionService {
  constructor(private readonly prisma: PrismaService) {}

  async start(res: Response, req: Request, userId: string, tenantId: string | null) {
    const token = newToken();
    const expiresAt = new Date(Date.now() + config.sessionTtlDays * 86_400_000);
    await this.prisma.system.session.create({
      data: {
        tokenHash: sha256(token),
        userId,
        tenantId,
        expiresAt,
        ip: req.ip ?? null,
        userAgent: req.headers['user-agent']?.slice(0, 300) ?? null,
      },
    });
    await this.prisma.system.user.update({ where: { id: userId }, data: { lastLoginAt: new Date() } });
    res.cookie(config.sessionCookie, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.cookieSecure,
      expires: expiresAt,
      path: '/',
    });
    return { token, expiresAt };
  }

  async revoke(sessionId: string) {
    await this.prisma.system.session.update({ where: { id: sessionId }, data: { revokedAt: new Date() } });
  }

  /** Revoke a user's sessions bound to a gym (used when staff access is disabled). */
  async revokeForUserInTenant(userId: string, tenantId: string) {
    await this.prisma.system.session.updateMany({
      where: { userId, tenantId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Revoke every session of a user, optionally keeping the current one (password change / reset). */
  async revokeAllForUser(userId: string, exceptSessionId?: string) {
    await this.prisma.system.session.updateMany({
      where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
      data: { revokedAt: new Date() },
    });
  }

  clearCookie(res: Response) {
    res.clearCookie(config.sessionCookie, { path: '/' });
  }
}
