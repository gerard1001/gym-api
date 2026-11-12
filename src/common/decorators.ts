import { SetMetadata } from '@nestjs/common';
import type { Permission } from '../shared';

export const IS_PUBLIC = 'isPublic';
export const NO_TENANT = 'noTenant';
export const PLATFORM_ADMIN = 'platformAdmin';
export const PERMISSIONS_KEY = 'permissions';
export const IS_WEBHOOK = 'isWebhook';

/** No authentication required. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Authenticated, but a selected gym is not required (e.g. /auth/me, platform admin). */
export const NoTenant = () => SetMetadata(NO_TENANT, true);
/** Platform administrators only (implies NoTenant). */
export const PlatformAdminOnly = () => SetMetadata(PLATFORM_ADMIN, true);
/** All listed permissions are required in the current gym. */
export const RequirePermissions = (...permissions: Permission[]) => SetMetadata(PERMISSIONS_KEY, permissions);
/**
 * Provider callback (e.g. Twilio): public, and exempt from the CSRF header check because the
 * handler verifies the provider's signature instead. Use only with signature checking.
 */
export const Webhook = () => SetMetadata(IS_WEBHOOK, true);
