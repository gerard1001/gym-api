import { AsyncLocalStorage } from 'node:async_hooks';
import { ForbiddenException } from '@nestjs/common';
import type { Permission, RenewalMode, StaffRole } from '../shared';
import { todayInTimezone } from '../shared';

export interface TenantSettings {
  id: string;
  name: string;
  currency: string;
  timezone: string;
  renewalMode: RenewalMode;
  expiringSoonDays: number;
}

/** Per-request state. Populated by AuthGuard; read by services and the tenant Prisma extension. */
export interface RequestContext {
  ip?: string;
  /** HTTP method (used by ZodPipe to reject empty PATCH bodies). */
  method?: string;
  sessionId?: string;
  userId?: string;
  userName?: string;
  isPlatformAdmin?: boolean;
  tenant?: TenantSettings;
  role?: StaffRole;
  staffMembershipId?: string;
  /** A platform admin working in `tenant` as GymPin support (no staff membership, no role). */
  support?: SupportVisit;
  permissions: Set<Permission>;
}

export interface SupportVisit {
  since: Date;
  endsAt: Date;
  /** The gym is suspended or archived: support can look, not change. */
  readOnly: boolean;
}

export const SUPPORT_SUFFIX = ' (GymPin support)';

export const requestContext = new AsyncLocalStorage<RequestContext>();

export function ctx(): RequestContext {
  const store = requestContext.getStore();
  if (!store) throw new Error('No request context');
  return store;
}

/** Run code (background jobs, scripts, tests) as a specific tenant. */
export function runAsTenant<T>(tenant: TenantSettings, fn: () => Promise<T>, extra: Partial<RequestContext> = {}) {
  return requestContext.run({ permissions: new Set(), ...extra, tenant }, fn);
}

export function currentTenant(): TenantSettings {
  const t = ctx().tenant;
  if (!t) throw new ForbiddenException('No gym selected');
  return t;
}

export function currentUserId(): string {
  const id = ctx().userId;
  if (!id) throw new ForbiddenException('Not signed in');
  return id;
}

/** The signed-in person as the gym's staff see them: "<name> (GymPin support)" during a support visit. */
export function actorLabel(): string | null {
  const c = ctx();
  if (!c.userName) return null;
  return c.support ? c.userName + SUPPORT_SUFFIX : c.userName;
}

export function hasPermission(p: Permission): boolean {
  return ctx().permissions.has(p);
}

export function requirePermission(p: Permission, message = 'You do not have permission to do this') {
  if (!hasPermission(p)) throw new ForbiddenException(message);
}

/** Today's calendar date in the current gym's timezone. */
export function gymToday(): string {
  return todayInTimezone(currentTenant().timezone);
}
