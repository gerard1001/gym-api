import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';

export const DEFAULT_PHONE_REGION: CountryCode = 'RW';

/**
 * Normalize a phone number to E.164 (e.g. "0788 123 456" -> "+250788123456").
 * Returns null when the number cannot be a valid phone number.
 */
export function normalizePhone(input: string, region: CountryCode = DEFAULT_PHONE_REGION): string | null {
  const raw = (input ?? '').trim();
  if (!raw) return null;
  // Accept "00" international prefix as "+".
  const cleaned = raw.startsWith('00') ? `+${raw.slice(2)}` : raw;
  const parsed = parsePhoneNumberFromString(cleaned, region);
  if (!parsed || !parsed.isValid()) return null;
  return parsed.number;
}

/** Human-friendly international format, e.g. "+250 788 123 456". */
export function formatPhone(e164: string | null | undefined): string {
  if (!e164) return '';
  const parsed = parsePhoneNumberFromString(e164);
  return parsed ? parsed.formatInternational() : e164;
}
