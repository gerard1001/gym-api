import { Prisma, type Subscription } from '@prisma/client';
import { addDays, subscriptionPaymentStatus, summarizeMembership, type CalendarDate } from '../shared';
import { fromDbDate, toDbDate } from '../common/db-dates';

export function presentSubscription(s: Subscription, today?: CalendarDate) {
  const startDate = fromDbDate(s.startDate);
  const endDate = fromDbDate(s.endDate);
  let state: string = s.status;
  if (today && s.status === 'ACTIVE') state = endDate < today ? 'EXPIRED' : startDate > today ? 'UPCOMING' : 'ACTIVE';
  return {
    id: s.id,
    planId: s.planId,
    planName: s.planName,
    kind: s.kind,
    status: s.status,
    /** Status including date-derived EXPIRED / UPCOMING. */
    state,
    startDate,
    endDate,
    listPrice: s.listPrice,
    price: s.price,
    priceOverrideReason: s.priceOverrideReason,
    amountPaid: s.amountPaid,
    balance: s.status === 'CANCELLED' ? 0 : s.price - s.amountPaid,
    paymentStatus: s.status === 'CANCELLED' ? 'CANCELLED' : subscriptionPaymentStatus(s.price, s.amountPaid),
    suspendedAt: fromDbDate(s.suspendedAt),
    suspendedReason: s.suspendedReason,
    cancelledAt: s.cancelledAt,
    cancelReason: s.cancelReason,
    createdAt: s.createdAt,
  };
}

export function summarize(subs: Subscription[], today: CalendarDate, expiringSoonDays: number) {
  const mapped = subs.map((s) => ({ ...presentSubscription(s, today), status: s.status }));
  const summary = summarizeMembership(mapped, today, expiringSoonDays);
  return {
    status: summary.status,
    validUntil: summary.validUntil,
    daysLeft: summary.daysLeft,
    currentPlan: summary.current?.planName ?? summary.upcoming?.planName ?? null,
    currentSubscriptionId: summary.current?.id ?? null,
    upcomingSubscriptionId: summary.upcoming?.id ?? null,
  };
}

/**
 * SQL equivalents of the derived membership statuses (see summarizeMembership in src/shared),
 * so the member list can filter and paginate in the database.
 */
export function membershipStatusWhere(filter: string, today: CalendarDate, expiringSoonDays: number): Prisma.MemberWhereInput {
  const t = toDbDate(today);
  const soon = toDbDate(addDays(today, expiringSoonDays));
  const activeCovering: Prisma.SubscriptionWhereInput = { status: 'ACTIVE', startDate: { lte: t }, endDate: { gte: t } };
  const suspended: Prisma.SubscriptionWhereInput = { status: 'SUSPENDED', startDate: { lte: t } };
  switch (filter) {
    case 'active':
      return { subscriptions: { some: activeCovering } };
    case 'expiring':
      return {
        AND: [
          { subscriptions: { some: activeCovering } },
          { subscriptions: { none: { status: { not: 'CANCELLED' }, endDate: { gt: soon } } } },
        ],
      };
    case 'suspended':
      return { AND: [{ subscriptions: { none: activeCovering } }, { subscriptions: { some: suspended } }] };
    case 'upcoming':
      return {
        AND: [
          { subscriptions: { none: activeCovering } },
          { subscriptions: { none: suspended } },
          { subscriptions: { some: { status: { not: 'CANCELLED' }, startDate: { gt: t } } } },
        ],
      };
    case 'expired':
      return {
        AND: [
          { subscriptions: { some: {} } },
          { subscriptions: { none: { status: 'ACTIVE', endDate: { gte: t } } } },
          { subscriptions: { none: { status: 'SUSPENDED' } } },
        ],
      };
    case 'none':
      return { subscriptions: { none: {} } };
    default:
      return {};
  }
}

/**
 * Member balances from the ledger: total due on non-cancelled subscriptions minus net completed
 * payments (payments − refunds). Positive = owes money, negative = credit.
 * Raw SQL: tenantId is filtered explicitly.
 */
export async function memberBalances(
  db: { $queryRaw: <T>(q: Prisma.Sql) => Promise<T> },
  tenantId: string,
  memberIds?: string[],
): Promise<Map<string, number>> {
  if (memberIds && memberIds.length === 0) return new Map();
  const memberFilter = memberIds ? Prisma.sql`AND m.id IN (${Prisma.join(memberIds.map((id) => Prisma.sql`${id}::uuid`))})` : Prisma.empty;
  const rows = await db.$queryRaw<{ id: string; balance: bigint }[]>(Prisma.sql`
    SELECT m.id, (COALESCE(d.due, 0) - COALESCE(p.paid, 0))::bigint AS balance
    FROM members m
    LEFT JOIN (
      SELECT "memberId", SUM(price) AS due FROM subscriptions
      WHERE "tenantId" = ${tenantId}::uuid AND status <> 'CANCELLED' GROUP BY "memberId"
    ) d ON d."memberId" = m.id
    LEFT JOIN (
      SELECT "memberId", SUM(CASE WHEN type = 'PAYMENT' THEN amount ELSE -amount END) AS paid FROM payments
      WHERE "tenantId" = ${tenantId}::uuid AND status = 'COMPLETED' GROUP BY "memberId"
    ) p ON p."memberId" = m.id
    WHERE m."tenantId" = ${tenantId}::uuid ${memberFilter}
      AND (d.due IS NOT NULL OR p.paid IS NOT NULL)
  `);
  return new Map(rows.map((r) => [r.id, Number(r.balance)]));
}

export async function membersOwing(db: Parameters<typeof memberBalances>[0], tenantId: string): Promise<Map<string, number>> {
  const all = await memberBalances(db, tenantId);
  return new Map([...all].filter(([, b]) => b > 0));
}
