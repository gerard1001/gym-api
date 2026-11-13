import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { SaasArea, SaasFeature } from '../shared';
import { ctx } from '../common/request-context';
import { SaasService } from './saas.service';

export const SAAS_FEATURE = 'saasFeature';
/** The route needs this feature in the gym's GymPin plan (402 FEATURE_NOT_IN_PLAN otherwise). */
export const RequireFeature = (feature: SaasFeature) => SetMetadata(SAAS_FEATURE, feature);

export const SAAS_AREA = 'saasArea';
/** Which part of the app the route's changes belong to (paused for gyms that have not paid). */
export const BillingArea = (area: SaasArea) => SetMetadata(SAAS_AREA, area);

/**
 * Never paused by the caller's gym: signing in/out, joining, paying GymPin, platform admin,
 * public pages, the member page (checked per gym in the service) and provider callbacks.
 */
const ALWAYS_ALLOWED = ['/api/saas', '/api/auth/', '/api/invitations/', '/api/admin', '/api/public', '/api/portal', '/api/webhooks', '/api/media'];
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Runs after AuthGuard (the gym is known by then). Applies the gym's GymPin plan: features, and
 * the areas a platform admin pauses for gyms that have not paid (per status, see restrictions).
 */
@Injectable()
export class SaasGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly saas: SaasService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const tenant = ctx().tenant;
    if (!tenant) return true;
    const req = context.switchToHttp().getRequest<Request>();
    const feature = this.reflector.getAllAndOverride<SaasFeature | undefined>(SAAS_FEATURE, [context.getHandler(), context.getClass()]);
    if (feature) await this.saas.assertFeature(feature, tenant.id);
    if (!SAFE.has(req.method)) {
      const path = req.originalUrl ?? req.url;
      if (!ALWAYS_ALLOWED.some((p) => path.startsWith(p))) {
        // Untagged changes count as gym settings.
        const area = this.reflector.getAllAndOverride<SaasArea | undefined>(SAAS_AREA, [context.getHandler(), context.getClass()]) ?? 'settings';
        await this.saas.assertAllowed(area, tenant.id);
      }
    }
    return true;
  }
}
