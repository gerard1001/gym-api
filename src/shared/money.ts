/** Number of minor units per currency. RWF, UGX and BIF have no minor unit in practice. */
const DECIMALS: Record<string, number> = { RWF: 0, UGX: 0, BIF: 0, USD: 2, EUR: 2, KES: 2, TZS: 2 };

export function currencyDecimals(currency: string): number {
  return DECIMALS[currency] ?? 2;
}

/** Convert a user-typed amount ("15,000" or "12.50") to integer minor units. Returns null if invalid. */
export function toMinorUnits(input: string | number, currency: string): number | null {
  const str = String(input).replace(/[\s,]/g, '');
  if (!/^\d+(\.\d+)?$/.test(str)) return null;
  const decimals = currencyDecimals(currency);
  const [whole, frac = ''] = str.split('.');
  if (frac.length > decimals) return null;
  const minor = Number(whole) * 10 ** decimals + Number((frac + '0'.repeat(decimals)).slice(0, decimals) || 0);
  return Number.isSafeInteger(minor) ? minor : null;
}

export function fromMinorUnits(minor: number, currency: string): number {
  return minor / 10 ** currencyDecimals(currency);
}

/**
 * "RWF 30,000", "USD 12.50": the ISO code, not a symbol (Intl shows RWF as "RF", which people do
 * not read as the currency). The space after the code is non-breaking, so it never wraps.
 */
export function formatMoney(minor: number, currency: string, locale = 'en-RW'): string {
  const decimals = currencyDecimals(currency);
  const amount = fromMinorUnits(minor, currency);
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      currencyDisplay: 'code',
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(amount);
  } catch {
    const digits = Math.abs(amount).toLocaleString('en', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    return `${amount < 0 ? '-' : ''}${currency}\u00a0${digits}`;
  }
}
