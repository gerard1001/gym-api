import { diffDays, type CalendarDate } from './dates';
import type { MembershipStatus, SubscriptionPaymentStatus } from './enums';

export interface SubscriptionLike {
  id: string;
  status: 'ACTIVE' | 'SUSPENDED' | 'CANCELLED';
  startDate: CalendarDate;
  endDate: CalendarDate;
}

export interface MembershipSummary<S extends SubscriptionLike = SubscriptionLike> {
  status: MembershipStatus;
  /** Active subscription covering today, else the suspended one. */
  current: S | null;
  /** Earliest subscription starting after today. */
  upcoming: S | null;
  /** Latest end date over active/suspended subscriptions — when the member's access really ends. */
  validUntil: CalendarDate | null;
  /** Days left until validUntil (0 = ends today). Negative when expired. */
  daysLeft: number | null;
}

/**
 * Derive a member's membership status from their subscription history.
 * Computed on read so it can never become stale (no nightly job needed for correctness).
 */
export function summarizeMembership<S extends SubscriptionLike>(
  subscriptions: readonly S[],
  today: CalendarDate,
  expiringSoonDays: number,
): MembershipSummary<S> {
  if (subscriptions.length === 0) {
    return { status: 'NONE', current: null, upcoming: null, validUntil: null, daysLeft: null };
  }
  const live = subscriptions.filter((s) => s.status !== 'CANCELLED');
  const byEndDesc = (a: S, b: S) => (a.endDate < b.endDate ? 1 : a.endDate > b.endDate ? -1 : 0);

  const activeCovering =
    live.filter((s) => s.status === 'ACTIVE' && s.startDate <= today && s.endDate >= today).sort(byEndDesc)[0] ?? null;
  // A suspended membership is frozen: it stays "current" even past its (not yet shifted) end date.
  const suspended = live.filter((s) => s.status === 'SUSPENDED' && s.startDate <= today).sort(byEndDesc)[0] ?? null;
  const upcoming =
    live.filter((s) => s.startDate > today).sort((a, b) => (a.startDate < b.startDate ? -1 : 1))[0] ?? null;

  const future = live.filter((s) => s.endDate >= today || s.status === 'SUSPENDED');
  const pool = future.length ? future : live.length ? live : [...subscriptions];
  const validUntil = [...pool].sort(byEndDesc)[0]?.endDate ?? null;
  const daysLeft = validUntil ? diffDays(today, validUntil) : null;

  let status: MembershipStatus;
  if (activeCovering) status = daysLeft !== null && daysLeft <= expiringSoonDays ? 'EXPIRING_SOON' : 'ACTIVE';
  else if (suspended) status = 'SUSPENDED';
  else if (upcoming) status = 'UPCOMING';
  else status = 'EXPIRED';

  return { status, current: activeCovering ?? suspended, upcoming, validUntil, daysLeft };
}

export function subscriptionPaymentStatus(price: number, amountPaid: number): SubscriptionPaymentStatus {
  if (price === 0) return amountPaid > 0 ? 'OVERPAID' : 'FREE';
  if (amountPaid <= 0) return 'UNPAID';
  if (amountPaid < price) return 'PARTIAL';
  if (amountPaid === price) return 'PAID';
  return 'OVERPAID';
}

export const MEMBERSHIP_STATUS_LABELS: Record<MembershipStatus, string> = {
  ACTIVE: 'Active',
  EXPIRING_SOON: 'Expiring soon',
  UPCOMING: 'Starts soon',
  SUSPENDED: 'Suspended',
  EXPIRED: 'Expired',
  NONE: 'No membership',
};
