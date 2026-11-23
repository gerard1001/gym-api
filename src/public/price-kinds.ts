import type { DurationUnit, PricingKind } from '../shared';

/** The plan kinds visitors compare across gyms. */
export const COMPARED_KINDS = ['dayPass', 'monthly', 'threeMonths', 'year'] as const;
export type ComparedKind = (typeof COMPARED_KINDS)[number];

type Option = { pricingKind: PricingKind; durationValue: number | null; durationUnit: DurationUnit | null; basePrice: number; salePrice: number | null };

/** Which compared kind a price option is (null: a visit pack, two weeks, …). */
export function comparedKind(o: Option): ComparedKind | null {
  if (o.pricingKind === 'DAY_PASS') return 'dayPass';
  if (o.pricingKind !== 'PERIOD' || !o.durationValue || !o.durationUnit) return null;
  const v = o.durationValue;
  switch (o.durationUnit) {
    case 'DAY':
      return v === 1 ? 'dayPass' : v === 30 ? 'monthly' : v === 90 ? 'threeMonths' : v === 365 ? 'year' : null;
    case 'WEEK':
      return v === 4 ? 'monthly' : v === 52 ? 'year' : null;
    case 'MONTH':
      return v === 1 ? 'monthly' : v === 3 ? 'threeMonths' : v === 12 ? 'year' : null;
    case 'YEAR':
      return v === 1 ? 'year' : null;
    default:
      return null;
  }
}

/** What a visitor pays now (sale price when on sale). */
export const priceNow = (o: Option) => o.salePrice ?? o.basePrice;

/** Cheapest price per compared kind among a gym's public options (missing = not offered). */
export function cheapestByKind(options: Option[]): Partial<Record<ComparedKind, number>> {
  const out: Partial<Record<ComparedKind, number>> = {};
  for (const o of options) {
    const k = comparedKind(o);
    if (!k) continue;
    const p = priceNow(o);
    if (out[k] == null || p < out[k]!) out[k] = p;
  }
  return out;
}
