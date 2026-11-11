import { addDays, diffDays, type CalendarDate } from './dates';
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
  /**
   * When the member's access really ends: the end of the unbroken run of memberships from today
   * (or from the next upcoming one). A gap ends the run, so days left and reminders count to the
   * gap, not to a membership that starts after it. In the past (expired): the latest end.
   */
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

  const validUntil = coverEnd(live, today) ?? [...(live.length ? live : subscriptions)].sort(byEndDesc)[0]?.endDate ?? null;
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
  SUSPENDED: 'Frozen',
  EXPIRED: 'Expired',
  NONE: 'No membership',
};

/**
 * End of continuous cover: start from what covers today (a frozen membership counts), or from the
 * earliest upcoming one, then follow memberships that start by the next day. Null when nothing
 * covers today or later.
 */
export function coverEnd<S extends SubscriptionLike>(live: readonly S[], today: CalendarDate): CalendarDate | null {
  const covering = live.filter((s) => s.startDate <= today && (s.endDate >= today || s.status === 'SUSPENDED'));
  const later = live.filter((s) => s.startDate > today).sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
  let cursor: CalendarDate;
  if (covering.length) cursor = covering.map((s) => s.endDate).sort().at(-1)!;
  else if (later.length) cursor = later[0].endDate;
  else return null;
  for (const s of later) {
    if (s.startDate > addDays(cursor, 1)) break;
    if (s.endDate > cursor) cursor = s.endDate;
  }
  return cursor;
}
