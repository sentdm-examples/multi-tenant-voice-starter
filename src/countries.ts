import { getCountries, parsePhoneNumberFromString } from 'libphonenumber-js/min';

const E164 = /^\+[1-9]\d{6,14}$/;
const KNOWN = new Set<string>(getCountries());

export const isE164 = (value: unknown): value is string => typeof value === 'string' && E164.test(value);

// The ISO 3166-1 alpha-2 country a phone number belongs to, or null when the text is not E.164 or the number
// matches no country. Shared prefixes such as +1 are told apart by area code, so +1 416 is CA and +1 212 is US.
export function countryOf(number: unknown): string | null {
  if (!isE164(number)) return null;
  return parsePhoneNumberFromString(number)?.country ?? null;
}

export type CountriesResult = { ok: true; value: string[] | null } | { ok: false; error: string };

// A list of country codes from a JSON array or a comma separated text. Codes are upper cased, listed once and checked
// against the countries the phone number library knows. null or undefined means every country. An empty list is
// refused, because Sent refuses it too: "at least one ISO 3166-1 alpha-2 code when the field is sent".
export function normalizeCountries(input: unknown): CountriesResult {
  if (input === null || input === undefined) return { ok: true, value: null };
  const items = typeof input === 'string' ? input.split(',') : Array.isArray(input) ? input : null;
  if (!items) return { ok: false, error: 'Allowed countries must be a list of two letter country codes, or empty for every country.' };
  const codes: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') return { ok: false, error: 'Every country must be a two letter code such as US.' };
    const code = item.trim().toUpperCase();
    if (code === '') continue;
    if (!/^[A-Z]{2}$/.test(code) || !KNOWN.has(code)) return { ok: false, error: `"${item.trim()}" is not a country code this app knows. Use two letters such as US or GB.` };
    if (!codes.includes(code)) codes.push(code);
  }
  if (codes.length === 0) return { ok: false, error: 'Name at least one country, or leave the list out to allow every country.' };
  return { ok: true, value: codes };
}

// A number for display and storage: the country code and the last digits stay, the middle is starred. Caller numbers are
// personal data, and the console never needs the whole number.
export function maskNumber(number: string): string {
  if (!isE164(number)) return '';
  const digits = number.slice(1);
  const keepStart = Math.max(1, Math.min(4, digits.length - 5));
  return `+${digits.slice(0, keepStart)}${'*'.repeat(digits.length - keepStart - 4)}${digits.slice(-4)}`;
}
