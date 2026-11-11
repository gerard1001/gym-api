import { Prisma, type MemberFreeze, type Subscription } from '@prisma/client';
import { addDays, subscriptionPaymentStatus, summarizeMembership, type CalendarDate, type FreezeState, type SubscriptionState } from '../shared';
import { fromDbDate, toDbDate } from '../common/db-dates';

/** Subscription rows as loaded for display; `freezes` should hold the ACTIVE freezes when present. */
export type SubscriptionRow = Subscription & { freezes?: MemberFreeze[] };

/** Prisma include that loads what presentSubscription/summarize need to detect freezes. */
export const ACTIVE_FREEZES = { freezes: { where: { status: 'ACTIVE' as const }, orderBy: { startDate: 'asc' as const } } };
export const SUBS_FOR_SUMMARY = { orderBy: { endDate: 'desc' as const }, take: 12, include: ACTIVE_FREEZES };

/** The freeze covering `day`, if any (only ACTIVE freezes count; open-ended ones run until ended). */
export function freezeOn(freezes: MemberFreeze[] | undefined, day: CalendarDate) {
  return (
    freezes?.find((f) => f.status === 'ACTIVE' && fromDbDate(f.startDate) <= day && (!f.endDate || fromDbDate(f.endDate) >= day)) ?? null
  );
}

export function presentFreeze(f: MemberFreeze, today?: CalendarDate) {
  const startDate = fromDbDate(f.startDate);
  const endDate = fromDbDate(f.endDate);
  let state: FreezeState = f.status;
  if (today && f.status === 'ACTIVE') state = startDate > today ? 'SCHEDULED' : endDate && endDate < today ? 'PAST' : 'CURRENT';
  return {
    id: f.id,
    subscriptionId: f.subscriptionId,
    /** First frozen day. */
    startDate,
    /** Last frozen day (null while open-ended). */
    endDate,
    /** Day the member is back: the day after endDate. */
    returnDate: endDate ? addDays(endDate, 1) : null,
    openEnded: !f.endDate,
    reason: f.reason,
    status: f.status,
    /** SCHEDULED / CURRENT / PAST for active freezes, else the status. */
    state,
    extendedDays: f.extendedDays,
    createdAt: f.createdAt,
  };
}

export function presentSubscription(s: SubscriptionRow, today?: CalendarDate) {
  const startDate = fromDbDate(s.startDate);
  const endDate = fromDbDate(s.endDate);
  const frozen = today ? freezeOn(s.freezes, today) : null;
  let state: SubscriptionState = s.status === 'SUSPENDED' ? 'FROZEN' : s.status;
  if (today && s.status === 'ACTIVE') {
    state = frozen ? 'FROZEN' : endDate < today ? 'EXPIRED' : startDate > today ? 'UPCOMING' : 'ACTIVE';
  }
  return {
    id: s.id,
    planId: s.planId,
    planName: s.planName,
    priceOptionId: s.priceOptionId,
    priceOptionName: s.priceOptionName,
    pricingKind: s.pricingKind,
    kind: s.kind,
    status: s.status,
    /** Status including date-derived EXPIRED / UPCOMING and FROZEN. */
    state,
    startDate,
    endDate,
    durationValue: s.durationValue,
    durationUnit: s.durationUnit,
    visitLimit: s.visitLimit,
    visitsUsed: s.visitsUsed,
    visitsLeft: s.visitLimit == null ? null : Math.max(0, s.visitLimit - s.visitsUsed),
    currency: s.currency,
    listPrice: s.listPrice,
    discountAmount: s.discountAmount,
    price: s.price,
    priceOverrideReason: s.priceOverrideReason,
    amountPaid: s.amountPaid,
    balance: s.status === 'CANCELLED' ? 0 : s.price - s.amountPaid,
    paymentStatus: s.status === 'CANCELLED' ? ('CANCELLED' as const) : subscriptionPaymentStatus(s.price, s.amountPaid),
    /** Sold on top of another membership on purpose (never moved when that one is extended). */
    isStacked: s.isStacked,
    stackReason: s.stackReason,
    /** MEMBER when the member pays; ACCOUNT when a billing account (company/group) does. */
    payer: s.billingAccountId ? ('ACCOUNT' as const) : ('MEMBER' as const),
    billingAccountId: s.billingAccountId,
    memberGroupId: s.memberGroupId,
    branchId: s.branchId,
    currentFreeze: frozen ? presentFreeze(frozen, today) : null,
    freezes: s.freezes ? s.freezes.map((f) => presentFreeze(f, today)) : undefined,
    suspendedAt: fromDbDate(s.suspendedAt),
    suspendedReason: s.suspendedReason,
    cancelledAt: s.cancelledAt,
    cancelReason: s.cancelReason,
    createdAt: s.createdAt,
  };
}

export function summarize(subs: SubscriptionRow[], today: CalendarDate, expiringSoonDays: number) {
  // A frozen subscription counts as SUSPENDED for the summary (shown as "Frozen").
  const mapped = subs.map((s) => ({
    ...presentSubscription(s, today),
    status: s.status === 'ACTIVE' && freezeOn(s.freezes, today) ? ('SUSPENDED' as const) : s.status,
  }));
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
  const frozenNow: Prisma.MemberFreezeWhereInput = { status: 'ACTIVE', startDate: { lte: t }, OR: [{ endDate: null }, { endDate: { gte: t } }] };
  const activeCovering: Prisma.SubscriptionWhereInput = {
    status: 'ACTIVE',
    startDate: { lte: t },
    endDate: { gte: t },
    freezes: { none: frozenNow },
  };
  // Frozen today (or a legacy SUSPENDED row).
  const suspended: Prisma.SubscriptionWhereInput = {
    OR: [
      { status: 'SUSPENDED', startDate: { lte: t } },
      { status: 'ACTIVE', freezes: { some: frozenNow } },
    ],
  };
  switch (filter) {
    case 'active':
      return { subscriptions: { some: activeCovering } };
    case 'expiring':
      return {
        AND: [
          { subscriptions: { some: activeCovering } },
          // Cover runs past the window only through a membership that has started by the day after
          // it (summarize follows the exact chain; a gap shorter than the window can differ).
          { subscriptions: { none: { status: { not: 'CANCELLED' }, endDate: { gt: soon }, startDate: { lte: toDbDate(addDays(today, expiringSoonDays + 1)) } } } },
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
          { subscriptions: { none: suspended } },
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
 * payments (payments − completed refunds). Positive = owes money, negative = credit.
 * Subscriptions paid by a billing account (company/group) and the account's payments are left out:
 * the member does not owe those.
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
      WHERE "tenantId" = ${tenantId}::uuid AND status <> 'CANCELLED' AND "billingAccountId" IS NULL GROUP BY "memberId"
    ) d ON d."memberId" = m.id
    LEFT JOIN (
      SELECT pay."memberId", SUM(pay.amount - COALESCE(r.refunded, 0)) AS paid
      FROM payments pay
      LEFT JOIN (
        SELECT "paymentId", SUM(amount) AS refunded FROM payment_refunds
        WHERE "tenantId" = ${tenantId}::uuid AND status = 'COMPLETED' GROUP BY "paymentId"
      ) r ON r."paymentId" = pay.id
      WHERE pay."tenantId" = ${tenantId}::uuid AND pay.status = 'COMPLETED' AND pay."memberId" IS NOT NULL
      GROUP BY pay."memberId"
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
