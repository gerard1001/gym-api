import { Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { config } from '../common/config';
import { newToken, sha256 } from '../common/crypto';

export interface SessionToken {
  /** Only for non-browser clients that ask for it (see `wantsToken`). */
  token?: string;
  tokenType?: 'Bearer';
  expiresAt: Date;
  sessionId: string;
}

/** Clients that send `X-Client: mobile` or `X-Client: api` (app, Postman, scripts). */
const TOKEN_CLIENTS = new Set(['mobile', 'api']);

/**
 * Browsers get only the httpOnly cookie, so page scripts can never read the session token. A
 * non-browser client opts in to receiving the raw token with the `X-Client` header.
 */
export function wantsToken(req: Request): boolean {
  const v = req.headers['x-client'];
  return typeof v === 'string' && TOKEN_CLIENTS.has(v.trim().toLowerCase());
}

@Injectable()
export class SessionService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Creates a session and sets the httpOnly cookie (web). The raw token is returned in the body
   * only when the client asks for it (`X-Client: mobile|api`), so API clients can send it as
   * `Authorization: Bearer <token>`.
   * Only its SHA-256 hash is stored, so a database leak does not expose usable tokens.
   */
  async start(res: Response, req: Request, userId: string, tenantId: string | null): Promise<SessionToken> {
    const token = newToken();
    const expiresAt = new Date(Date.now() + config.sessionTtlDays * 86_400_000);
    const session = await this.prisma.system.session.create({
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
    return wantsToken(req) ? { token, tokenType: 'Bearer', expiresAt, sessionId: session.id } : { expiresAt, sessionId: session.id };
  }

  /** The signed-in user's active (not revoked, not expired) sessions, newest activity first. */
  async listForUser(userId: string, currentSessionId?: string) {
    const sessions = await this.prisma.system.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      include: { tenant: { select: { id: true, name: true } } },
      orderBy: { lastUsedAt: 'desc' },
    });
    return sessions.map((s) => ({
      id: s.id,
      current: s.id === currentSessionId,
      gym: s.tenant,
      ip: s.ip,
      userAgent: s.userAgent,
      createdAt: s.createdAt,
      lastUsedAt: s.lastUsedAt,
      expiresAt: s.expiresAt,
    }));
  }

  /** Revoke one of the user's own sessions. Returns false if it is not theirs or already ended. */
  async revokeOwn(userId: string, sessionId: string): Promise<boolean> {
    const { count } = await this.prisma.system.session.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return count === 1;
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

  /**
   * Revoke every active session of a user, optionally keeping the current one (password change /
   * reset, "sign out other devices"). Returns how many were revoked; already-expired sessions are
   * not counted, matching what `listForUser` shows.
   */
  async revokeAllForUser(userId: string, exceptSessionId?: string): Promise<number> {
    const { count } = await this.prisma.system.session.updateMany({
      where: {
        userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
      },
      data: { revokedAt: new Date() },
    });
    return count;
  }

  clearCookie(res: Response) {
    res.clearCookie(config.sessionCookie, { path: '/' });
  }
}
