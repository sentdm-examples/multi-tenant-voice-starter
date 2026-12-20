import { countryOf } from './countries';

// The limits that apply to one tenant. They are also written to the tenant's agent at Sent as `limits`, and they decide
// every call the callback is asked about.
export interface TenantLimits {
  maxConcurrentCalls: number;
  // null means every country.
  allowedCountries: string[] | null;
  maxCallSeconds: number;
}

export type RejectReason = 'suspended' | 'country_not_allowed' | 'concurrent_limit' | 'unsupported';

export type Decision = { admit: true } | { admit: false; reason: RejectReason; sentReason: 'busy' | 'declined' };

// The phone number of the other party. For a call to the tenant's number that is the caller. For a call the tenant's app
// places that is the dialed number. This is the rule of this starter: Sent's docs call `allowed_countries` "the countries the
// agent may call" and do not say which party is matched on an inbound call.
export type Peer = { kind: 'number'; number: string; country: string | null } | { kind: 'anonymous' } | { kind: 'internal' };

export interface Address {
  kind?: unknown;
  number?: unknown;
  identity?: unknown;
  name?: unknown;
}

export function peerOf(direction: 'inbound' | 'outbound', from: Address | undefined, to: Address | undefined): Peer {
  const party = direction === 'inbound' ? from : to;
  if (party?.kind === 'number' && typeof party.number === 'string') return { kind: 'number', number: party.number, country: countryOf(party.number) };
  if (party?.kind === 'user' || party?.kind === 'conference') return { kind: 'internal' };
  return { kind: 'anonymous' };
}

// A hidden caller and a number that matches no country fail closed when a list is set: the platform cannot show the
// caller is in an allowed country, so it does not take the call. A call with no phone number on the other side (an app user
// or a conference room) has no country to check.
export function countryAllowed(allowed: string[] | null, peer: Peer): boolean {
  if (allowed === null || peer.kind === 'internal') return true;
  if (peer.kind === 'anonymous') return false;
  return peer.country !== null && allowed.includes(peer.country);
}

export interface DecisionInput {
  suspended: boolean;
  limits: TenantLimits;
  peer: Peer;
  // Calls of this tenant that are live right now, not counting the call being decided.
  live: number;
  // False for a shape of call this starter does not route, such as a conference room.
  supported: boolean;
}

// Order matters. A suspended tenant takes nothing. A caller from a country the tenant does not serve is declined before the
// concurrency count, so that call can never show up as "busy". Then the concurrency limit decides.
export function decide(input: DecisionInput): Decision {
  if (input.suspended) return { admit: false, reason: 'suspended', sentReason: 'declined' };
  if (!input.supported) return { admit: false, reason: 'unsupported', sentReason: 'declined' };
  if (!countryAllowed(input.limits.allowedCountries, input.peer)) return { admit: false, reason: 'country_not_allowed', sentReason: 'declined' };
  if (input.live >= input.limits.maxConcurrentCalls) return { admit: false, reason: 'concurrent_limit', sentReason: 'busy' };
  return { admit: true };
}

// How long a call that never reported its end still counts as live: the tenant's longest call plus five minutes for the end
// event to arrive. Without it, one lost event would hold a concurrency slot forever.
export const STALE_GRACE_SECONDS = 300;
export const staleAfterSeconds = (limits: Pick<TenantLimits, 'maxCallSeconds'>): number => limits.maxCallSeconds + STALE_GRACE_SECONDS;

export interface LiveCall {
  status: 'initiated' | 'answered' | 'completed' | 'failed' | 'rejected';
  // When the call was last heard from: admitted, or moved by an event or a read from Sent.
  updatedAt: string;
}

// Whether a call still uses a slot. A call counts until it has ended or has gone stale, and not before. Nothing here guesses that a
// quiet call is over: Sent's record of a call between two browser lines of an agent tenant had no answered time and read INITIATED while
// the call was connected (observed on 2026-12-20, a call of 164 seconds), so a call that has not been reported ended may be live. The
// stores write the same rule in SQL: `status IN ('initiated', 'answered') AND updated_at >= now - staleAfterSeconds`.
export function countsAsLive(call: LiveCall, nowMs: number, staleAfterSeconds: number): boolean {
  if (call.status !== 'initiated' && call.status !== 'answered') return false;
  return (nowMs - Date.parse(call.updatedAt)) / 1000 <= staleAfterSeconds;
}
