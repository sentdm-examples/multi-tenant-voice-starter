// The browser lines of a tenant. Each is one voice identity at Sent, bound to the tenant's number when its token is minted, so a call
// a line places is asked about on the tenant's callback and counts against the tenant's limits. Lines come in pairs: a and b call
// each other, and so do c and d. Two pairs let one operator hold two calls at once, which is how the concurrent call limit is tried.
export const VOICE_LINES = ['a', 'b', 'c', 'd'] as const;
export type VoiceLine = (typeof VOICE_LINES)[number];

export const isVoiceLine = (value: unknown): value is VoiceLine => typeof value === 'string' && (VOICE_LINES as readonly string[]).includes(value);

const PARTNER: Record<VoiceLine, VoiceLine> = { a: 'b', b: 'a', c: 'd', d: 'c' };
export const partnerLine = (line: VoiceLine): VoiceLine => PARTNER[line];

// Sent allows letters, digits, `-` and `_` in an identity, up to 200 characters. A tenant id is a UUID, so this is 40 characters.
export const voiceIdentity = (tenantId: string, line: VoiceLine): string => `op-${tenantId}-${line}`;
