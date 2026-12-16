// These checks mirror the API so mistakes show up before a request is sent. The API stays the source of truth.

export type Errors<K extends string> = Partial<Record<K, string>>;

const E164 = /^\+[1-9]\d{6,14}$/;

export interface LimitFields {
  maxConcurrentCalls: string;
  allowedCountries: string;
  maxCallSeconds: string;
}

export interface ParsedLimits {
  maxConcurrentCalls: number;
  // null means every country.
  allowedCountries: string[] | null;
  maxCallSeconds: number;
}

// "US, CA" becomes ["US", "CA"], and an empty field becomes null for every country.
export function parseCountryList(text: string): string[] | null {
  const codes = [...new Set(text.split(/[\s,]+/).map((code) => code.trim().toUpperCase()).filter((code) => code !== ''))];
  return codes.length === 0 ? null : codes;
}

export function validateLimits(fields: LimitFields, cap: number): { errors: Errors<keyof LimitFields>; value: ParsedLimits | null } {
  const errors: Errors<keyof LimitFields> = {};
  const concurrent = Number(fields.maxConcurrentCalls);
  const length = Number(fields.maxCallSeconds);
  if (!/^\d+$/.test(fields.maxConcurrentCalls.trim()) || concurrent < 1 || concurrent > cap) errors.maxConcurrentCalls = `Use a whole number from 1 to ${cap}.`;
  if (!/^\d+$/.test(fields.maxCallSeconds.trim()) || length < 60 || length > 14_400) errors.maxCallSeconds = 'Use a whole number of seconds from 60 to 14400.';
  const codes = parseCountryList(fields.allowedCountries);
  if (codes?.some((code) => !/^[A-Z]{2}$/.test(code))) errors.allowedCountries = 'Use two letter country codes such as US, CA, or leave it empty for every country.';
  if (Object.keys(errors).length > 0) return { errors, value: null };
  return { errors, value: { maxConcurrentCalls: concurrent, allowedCountries: codes, maxCallSeconds: length } };
}

export const validE164 = (value: string): boolean => E164.test(value.trim());

export interface TenantFields {
  name: string;
  forwardNumber: string;
  number: string;
  areaCode: string;
  websocketUrl: string;
  routing: 'agent' | 'callback';
}

export function validateTenant(fields: TenantFields): Errors<keyof TenantFields> {
  const errors: Errors<keyof TenantFields> = {};
  const name = fields.name.trim();
  if (name.length < 2 || name.length > 40) errors.name = 'Use 2 to 40 characters.';
  if (fields.forwardNumber.trim() !== '' && !validE164(fields.forwardNumber)) errors.forwardNumber = 'Use E.164 format, such as +12125550100.';
  if (fields.routing === 'callback' && fields.forwardNumber.trim() === '') errors.forwardNumber = 'Calls answered by this app need a desk number to ring.';
  if (fields.number.trim() !== '' && !validE164(fields.number)) errors.number = 'Use E.164 format, such as +12125550100.';
  if (fields.areaCode.trim() !== '' && fields.number.trim() !== '') errors.areaCode = 'Give a number or an area code, not both.';
  else if (fields.areaCode.trim() !== '' && !/^\d{3}$/.test(fields.areaCode.trim())) errors.areaCode = 'Use three digits, such as 212.';
  if (fields.websocketUrl.trim() !== '' && !/^wss:\/\/[^\s@/]+/.test(fields.websocketUrl.trim())) errors.websocketUrl = 'Use a wss:// address without credentials.';
  return errors;
}
