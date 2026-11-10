import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { effectivePermissions, type Permission } from '../shared';
import { PrismaService } from '../prisma/prisma.service';
import { config } from './config';
import { sha256 } from './crypto';
import { IS_PUBLIC, NO_TENANT, PERMISSIONS_KEY, PLATFORM_ADMIN } from './decorators';
import { ctx } from './request-context';

const TOUCH_INTERVAL_MS = 5 * 60_000;

/**
 * Global guard: resolves the session, the selected gym and the staff member's permissions,
 * stores them in the request context, then enforces route metadata. Routes require a gym
 * context unless marked @NoTenant / @PlatformAdminOnly, so new routes are protected by default.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets);
    const req = context.switchToHttp().getRequest<Request>();
    const token = extractToken(req);

    if (!token) {
      if (isPublic) return true;
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Please sign in' });
    }

    const session = await this.prisma.system.session.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: true, tenant: true },
    });
    const valid = session && !session.revokedAt && session.expiresAt > new Date();
    if (!valid) {
      if (isPublic) return true;
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Your session has ended. Please sign in again.' });
    }

    if (session.user.status === 'SUSPENDED') {
      if (isPublic) return true;
      throw new ForbiddenException({ code: 'ACCOUNT_SUSPENDED', message: 'Your account is suspended. Contact support.' });
    }

    const store = ctx();
    store.sessionId = session.id;
    store.userId = session.userId;
    store.userName = session.user.fullName;
    store.isPlatformAdmin = session.user.isPlatformAdmin;

    if (session.tenantId && session.tenant) {
      const staff = await this.prisma.system.staffMembership.findUnique({
        where: { tenantId_userId: { tenantId: session.tenantId, userId: session.userId } },
      });
      const tenantOk = session.tenant.status === 'ACTIVE';
      if (staff && staff.status === 'ACTIVE' && tenantOk) {
        const t = session.tenant;
        store.tenant = {
          id: t.id,
          name: t.name,
          currency: t.currency,
          timezone: t.timezone,
          renewalMode: t.renewalMode,
          expiringSoonDays: t.expiringSoonDays,
        };
        store.role = staff.role;
        store.staffMembershipId = staff.id;
        store.permissions = new Set(effectivePermissions(staff.role, staff.grants, staff.revokes));
      } else if (!isPublic && !this.reflector.getAllAndOverride<boolean>(NO_TENANT, targets)) {
        const message = !tenantOk
          ? `${session.tenant.name} is ${session.tenant.status === 'SUSPENDED' ? 'suspended' : 'deactivated'}. Contact support.`
          : 'Your access to this gym has been disabled.';
        throw new ForbiddenException({ code: 'GYM_UNAVAILABLE', message });
      }
    }

    if (Date.now() - session.lastUsedAt.getTime() > TOUCH_INTERVAL_MS) {
      void this.prisma.system.session
        .update({ where: { id: session.id }, data: { lastUsedAt: new Date() } })
        .catch(() => undefined);
    }

    if (isPublic) return true;

    if (this.reflector.getAllAndOverride<boolean>(PLATFORM_ADMIN, targets)) {
      if (!store.isPlatformAdmin) throw new ForbiddenException('Platform administrators only');
      return true;
    }

    if (!this.reflector.getAllAndOverride<boolean>(NO_TENANT, targets) && !store.tenant) {
      throw new ForbiddenException({ code: 'NO_GYM', message: 'Select a gym first' });
    }

    const required = this.reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, targets) ?? [];
    const missing = required.filter((p) => !store.permissions.has(p));
    if (missing.length) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to do this', missing });
    }
    return true;
  }
}

/**
 * An explicit `Authorization: Bearer` header wins over the cookie, so API clients are never
 * overridden by a stale cookie left in their jar. Browsers only send the cookie.
 */
function extractToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    const token = header.slice(7).trim();
    if (token) return token;
  }
  return (req as any).cookies?.[config.sessionCookie] ?? null;
}
