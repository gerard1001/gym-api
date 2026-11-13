import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_WEBHOOK } from './decorators';
import type { Request } from 'express';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF protection for cookie sessions: state-changing requests must carry a custom header,
 * which browsers will not send cross-site without a CORS preflight (and CORS is not enabled
 * for foreign origins). Combined with SameSite=Lax cookies.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (SAFE.has(req.method)) return true;
    // Signature-verified provider callbacks (no cookies involved).
    if (this.reflector.getAllAndOverride<boolean>(IS_WEBHOOK, [context.getHandler(), context.getClass()])) return true;
    if (req.headers['x-requested-with']) return true;
    // Bearer-token clients (scripts, future mobile apps) are not exposed to CSRF.
    if (req.headers.authorization?.startsWith('Bearer ')) return true;
    throw new ForbiddenException({ code: 'CSRF', message: 'Missing X-Requested-With header' });
  }
}
