import type { Tenant } from '@prisma/client';
import { SUPPORT_HOURS, SUPPORT_PERMISSIONS } from '../shared';
import type { RequestContext, SupportVisit, TenantSettings } from './request-context';

/** The gym's settings every request carries (see TenantSettings). */
export const tenantSettings = (t: Tenant): TenantSettings => ({
  id: t.id,
  name: t.name,
  currency: t.currency,
  timezone: t.timezone,
  renewalMode: t.renewalMode,
  expiringSoonDays: t.expiringSoonDays,
});

/**
 * The support visit that started at `since` in this gym, or null once it is over: its time is up
 * (SUPPORT_HOURS) or the gym was deleted. A suspended or archived gym can be visited, read only.
 */
export function supportVisit(since: Date, t: Pick<Tenant, 'status' | 'deletedAt'>, now = new Date()): SupportVisit | null {
  const endsAt = new Date(since.getTime() + SUPPORT_HOURS * 3_600_000);
  if (t.deletedAt || endsAt <= now) return null;
  return { since, endsAt, readOnly: t.status !== 'ACTIVE' };
}

/** The request works in the gym as GymPin support: the owner's permissions, no role, no staff membership. */
export function applySupport(store: RequestContext, t: Tenant, visit: SupportVisit) {
  store.tenant = tenantSettings(t);
  store.support = visit;
  store.role = undefined;
  store.staffMembershipId = undefined;
  store.permissions = new Set(SUPPORT_PERMISSIONS);
}

/** The request no longer works in any gym (after leaving it). */
export function clearTenant(store: RequestContext) {
  store.tenant = undefined;
  store.support = undefined;
  store.role = undefined;
  store.staffMembershipId = undefined;
  store.permissions = new Set();
}
