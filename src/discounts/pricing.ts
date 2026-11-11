import type { Discount, DiscountPlan, PlanPriceDiscount, PlanPriceOption, Promotion } from '@prisma/client';
import { formatMoney, type CalendarDate, type DiscountSkipReason, type DiscountSource } from '../shared';
import { fromDbDate } from '../common/db-dates';

export type DiscountWithTargets = Discount & { plans: DiscountPlan[]; priceOptions: PlanPriceDiscount[] };

/** Where a discount came from: picked by staff, the group's default, or a promotion. */
export type { DiscountSource };

export interface Candidate {
  source: DiscountSource;
  discount: DiscountWithTargets;
  promotion?: Promotion | null;
  /** Asked for explicitly (picked or code entered): failing eligibility is an error on create. */
  explicit: boolean;
}

export interface PricingContext {
  today: CalendarDate;
  currency: string;
  planId: string;
  option: PlanPriceOption;
  /** Price after the option's sale price, before discounts. */
  offerPrice: number;
  memberGroupId: string | null;
  /** Current members of memberGroupId. */
  groupSize: number;
  /** Member has never had a (non-cancelled) membership. */
  isNewMember: boolean;
  /** Member had memberships but none is current or upcoming. */
  isReturning: boolean;
  /** promotionId → this member's redemptions on non-cancelled memberships. */
  memberRedemptions: Map<string, number>;
}

export interface AppliedLine {
  candidate: Candidate;
  label: string;
  /** Basis points for PERCENT, minor units otherwise. */
  appliedValue: number;
  amount: number;
}

export interface SkippedLine {
  candidate: Candidate;
  reason: DiscountSkipReason;
  message: string;
}

const DAYS: Record<string, number> = { DAY: 1, WEEK: 7, MONTH: 30, YEAR: 365 };

/** Approximate length of what is sold, in days (for minimum-duration rules). */
function optionDays(o: PlanPriceOption): number {
  if (o.pricingKind === 'DAY_PASS') return 1;
  if (o.pricingKind === 'VISIT_PACK') return o.validityDays ?? 0;
  return (o.durationValue ?? 0) * DAYS[o.durationUnit ?? 'DAY'];
}

/** "20% off", "5,000 RWF off", "Pay 30,000 RWF". */
export function discountLabel(d: Pick<Discount, 'valueType' | 'value'>, currency: string): string {
  if (d.valueType === 'PERCENT') return `${d.value / 100}% off`;
  if (d.valueType === 'FIXED') return `${formatMoney(d.value, currency)} off`;
  return `Pay ${formatMoney(d.value, currency)}`;
}

/** Why a discount (or its promotion) cannot be used here, or null. */
export function ineligibility(c: Candidate, ctx: PricingContext): { reason: DiscountSkipReason; message: string } | null {
  const d = c.discount;
  const no = (reason: DiscountSkipReason, message: string) => ({ reason, message });
  if (d.status !== 'ACTIVE') return no('DISCOUNT_INACTIVE', `"${d.name}" is not active`);
  const from = fromDbDate(d.validFrom);
  const until = fromDbDate(d.validUntil);
  if (from && from > ctx.today) return no('NOT_STARTED', `"${d.name}" starts on ${from}`);
  if (until && until < ctx.today) return no('EXPIRED', `"${d.name}" ended on ${until}`);
  if (d.usageLimit != null && d.usageCount >= d.usageLimit) return no('USED_UP', `"${d.name}" has been used ${d.usageLimit} times already`);
  if (d.plans.length && !d.plans.some((p) => p.planId === ctx.planId)) return no('WRONG_PLAN', `"${d.name}" does not apply to this plan`);
  if (d.priceOptions.length && !d.priceOptions.some((o) => o.priceOptionId === ctx.option.id)) {
    return no('WRONG_OPTION', `"${d.name}" does not apply to "${ctx.option.label}"`);
  }
  if (d.scope === 'GROUP' && !ctx.memberGroupId) return no('GROUP_ONLY', `"${d.name}" is only for sales through a group`);
  if (d.minimumGroupSize && ctx.groupSize < d.minimumGroupSize) {
    return no('GROUP_TOO_SMALL', `"${d.name}" needs a group of at least ${d.minimumGroupSize} (this one has ${ctx.groupSize})`);
  }
  if (d.minimumDurationValue && d.minimumDurationUnit) {
    if (optionDays(ctx.option) < d.minimumDurationValue * DAYS[d.minimumDurationUnit]) {
      return no('TOO_SHORT', `"${d.name}" needs at least ${d.minimumDurationValue} ${d.minimumDurationUnit.toLowerCase()}(s)`);
    }
  }
  const p = c.promotion;
  if (p) {
    if (p.status !== 'ACTIVE') return no('PROMOTION_NOT_ACTIVE', `Promotion "${p.name}" is ${p.status.toLowerCase()}`);
    const pf = fromDbDate(p.validFrom);
    const pu = fromDbDate(p.validUntil);
    if (pf && pf > ctx.today) return no('PROMOTION_NOT_STARTED', `Promotion "${p.name}" starts on ${pf}`);
    if (pu && pu < ctx.today) return no('PROMOTION_EXPIRED', `Promotion "${p.name}" ended on ${pu}`);
    if (p.usageLimit != null && p.usageCount >= p.usageLimit) return no('PROMOTION_USED_UP', `Promotion "${p.name}" has no uses left`);
    if (p.perMemberLimit != null && (ctx.memberRedemptions.get(p.id) ?? 0) >= p.perMemberLimit) {
      return no('PROMOTION_MEMBER_LIMIT', `This member already used "${p.name}"`);
    }
    if (p.audience === 'NEW_MEMBERS' && !ctx.isNewMember) return no('NEW_MEMBERS_ONLY', `"${p.name}" is for new members only`);
    if (p.audience === 'RETURNING' && !ctx.isReturning) return no('RETURNING_ONLY', `"${p.name}" is for returning members only`);
  }
  return null;
}

/** Amount one discount takes off `running` (never below zero). */
function amountOff(d: Discount, running: number): number {
  let off: number;
  if (d.valueType === 'PERCENT') off = Math.floor((running * d.value) / 10_000);
  else if (d.valueType === 'FIXED') off = d.value;
  else off = running - d.value;
  if (d.maxDiscountAmount != null) off = Math.min(off, d.maxDiscountAmount);
  return Math.max(0, Math.min(off, running));
}

function applySet(set: Candidate[], offerPrice: number, currency: string): AppliedLine[] {
  let running = offerPrice;
  return set.map((c) => {
    const amount = amountOff(c.discount, running);
    running -= amount;
    const name = c.promotion ? `${c.promotion.name}${c.promotion.code ? ` (${c.promotion.code})` : ''}` : c.discount.name;
    return { candidate: c, label: `${name}: ${discountLabel(c.discount, currency)}`, appliedValue: c.discount.value, amount };
  });
}

/**
 * Picks the discounts to apply. Combinable discounts stack (in the order given); a
 * non-combinable discount stands alone. The option with the biggest total saving wins and the
 * others are reported as skipped with the reason.
 */
export function priceWithDiscounts(candidates: Candidate[], ctx: PricingContext) {
  const skipped: SkippedLine[] = [];
  const seen = new Set<string>();
  const eligible: Candidate[] = [];
  for (const c of candidates) {
    if (seen.has(c.discount.id)) continue; // the same discount reached through two sources
    seen.add(c.discount.id);
    const why = ineligibility(c, ctx);
    if (why) skipped.push({ candidate: c, ...why });
    else eligible.push(c);
  }

  const combinable = eligible.filter((c) => c.discount.combinable);
  const sets: Candidate[][] = eligible.filter((c) => !c.discount.combinable).map((c) => [c]);
  if (combinable.length) sets.push(combinable);

  let best: AppliedLine[] = [];
  let bestTotal = 0;
  for (const set of sets) {
    const lines = applySet(set, ctx.offerPrice, ctx.currency);
    const total = lines.reduce((s, l) => s + l.amount, 0);
    if (total > bestTotal) {
      best = lines;
      bestTotal = total;
    }
  }
  const used = new Set(best.map((l) => l.candidate.discount.id));
  for (const c of eligible) {
    if (!used.has(c.discount.id)) {
      skipped.push({ candidate: c, reason: 'BETTER_DISCOUNT_APPLIED', message: `"${c.discount.name}" can't be combined — a bigger saving was applied` });
    }
  }
  return { applied: best.filter((l) => l.amount > 0), skipped, total: bestTotal, price: ctx.offerPrice - bestTotal };
}

/** API shape of a pricing result (for previews and sale responses). */
export function presentPricing(r: ReturnType<typeof priceWithDiscounts>) {
  const src = (c: Candidate) => ({
    source: c.source,
    discountId: c.discount.id,
    discountName: c.discount.name,
    promotionId: c.promotion?.id ?? null,
    promotionName: c.promotion?.name ?? null,
  });
  return {
    applied: r.applied.map((l) => ({ ...src(l.candidate), label: l.label, amount: l.amount })),
    notApplied: r.skipped.map((s) => ({ ...src(s.candidate), reason: s.reason, message: s.message })),
    total: r.total,
  };
}
