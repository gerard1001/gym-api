import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { SaasFeature } from '../shared';
import { ctx } from '../common/request-context';
import { SaasService } from './saas.service';

export const SAAS_FEATURE = 'saasFeature';
/** The route needs this feature in the gym's GymPin plan (402 FEATURE_NOT_IN_PLAN otherwise). */
export const RequireFeature = (feature: SaasFeature) => SetMetadata(SAAS_FEATURE, feature);

/** Still allowed while a gym is read-only: signing in/out, and paying GymPin. */
const READ_ONLY_ALLOWED = ['/api/saas', '/api/auth/', '/api/invitations/'];
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Runs after AuthGuard (the gym is known by then). Applies the gym's GymPin plan: features, and
 * read-only mode when the plan is unpaid (SUSPENDED) or ended (CANCELLED).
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
      if (!READ_ONLY_ALLOWED.some((p) => path.startsWith(p))) await this.saas.assertWritable(tenant.id);
    }
    return true;
  }
}
