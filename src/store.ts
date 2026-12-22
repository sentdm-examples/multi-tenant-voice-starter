import type { Config } from './config';
import type { TenantLimits, RejectReason } from './policy';

export type TenantStatus = 'provisioning' | 'ready' | 'needs_attention' | 'failed';
export type Routing = 'agent' | 'callback';
export type BillingMode = 'organization' | 'tenant';
// The local view of a call. `rejected` is a call this app turned away from the callback. Sent reports that as call.failed with reason `rejected`.
export type CallStatus = 'initiated' | 'answered' | 'completed' | 'failed' | 'rejected';
export type CallDirection = 'inbound' | 'outbound';

export class DuplicateError extends Error {
  constructor(readonly field: 'name' | 'profile' | 'number' | 'call') {
    super(`duplicate ${field}`);
  }
}

export interface TenantRow extends TenantLimits {
  id: string;
  name: string;
  status: TenantStatus;
  failureReason: string | null;
  billing: BillingMode;
  // The Sent sender profile. Every voice request for this tenant carries its id as x-profile-id.
  profileId: string | null;
  routing: Routing;
  agentId: string | null;
  greeting: string | null;
  websocketUrl: string | null;
  // Where a call goes when no agent takes it: a human desk. Required when routing is `callback`.
  forwardNumber: string | null;
  // The tenant's own voice number in E.164, and the area code asked for when the number was requested.
  number: string | null;
  areaCode: string | null;
  // ACTIVE or INACTIVE, as Sent reports the number.
  numberStatus: string | null;
  // agent, agent_pending, callback or none, as Sent reports it.
  routesTo: string | null;
  // The number's callback secret, sealed with SECRETS_KEY. Never returned by the API.
  callbackSecret: string | null;
  limitsSyncedAt: string | null;
  limitsError: string | null;
  suspended: boolean;
  createAttempts: number;
  createdAt: string;
  updatedAt: string;
}

export interface NewTenant extends TenantLimits {
  id: string;
  name: string;
  billing: BillingMode;
  routing: Routing;
  greeting: string | null;
  websocketUrl: string | null;
  forwardNumber: string | null;
  number: string | null;
  areaCode: string | null;
}

// The columns `updateTenant` may change. The id, the name and the creation time never change.
export type TenantPatch = Partial<
  Pick<
    TenantRow,
    | 'status'
    | 'failureReason'
    | 'profileId'
    | 'agentId'
    | 'greeting'
    | 'websocketUrl'
    | 'forwardNumber'
    | 'number'
    | 'numberStatus'
    | 'routesTo'
    | 'callbackSecret'
    | 'maxConcurrentCalls'
    | 'allowedCountries'
    | 'maxCallSeconds'
    | 'limitsSyncedAt'
    | 'limitsError'
    | 'suspended'
    | 'createAttempts'
  >
>;

export interface CallRow {
  id: string;
  tenantId: string;
  number: string;
  direction: CallDirection | null;
  // agent for a call an agent answers, inapp for a call the callback decides. Null until an event or a read tells.
  mode: string | null;
  agentId: string | null;
  // The country of the other party and the number with its middle starred. Only known for calls the callback was asked about, or that a read from Sent filled in.
  peerCountry: string | null;
  peerMasked: string | null;
  status: CallStatus;
  // Set when the callback decided this call.
  decision: 'admitted' | 'rejected' | null;
  decisionReason: RejectReason | null;
  // How long the callback took to decide this call, in milliseconds, from the question's arrival to the decision. It includes the read of Sent's calls when the question was at the limit. Null for a call that no question decided.
  decisionMs: number | null;
  failureReason: string | null;
  agentConnected: boolean;
  durationSeconds: number | null;
  price: number | null;
  startedAt: string;
  updatedAt: string;
  endedAt: string | null;
}

export interface CallEvent {
  // call.initiated, call.answered, call.agent_connected, call.completed, call.failed or call.recording_ready
  event: string;
  callId: string;
  number: string;
  mode: string | null;
  agentId: string | null;
  // payload.updated_at when it parses, otherwise the envelope timestamp.
  occurredAt: string;
  durationSeconds: number | null;
  price: number | null;
  reason: string | null;
}

export type EventOutcome = 'applied' | 'duplicate';

export interface AdmitInput {
  tenantId: string;
  callId: string;
  number: string;
  direction: CallDirection;
  peerCountry: string | null;
  peerMasked: string | null;
  now: Date;
  // Seconds after which a live call that never ended stops counting.
  staleAfterSeconds: number;
}

export interface Admission {
  call: CallRow;
  // True when the callback had already decided this call id. Sent retries a question once, and the retry gets the same answer.
  replay: boolean;
}

// What the callback decides inside the lock. `live` counts this tenant's other calls.
export type Decide = (live: number) => { admit: true } | { admit: false; reason: RejectReason };

// A call as Sent lists it, used to fill in or correct what the webhooks did not say.
export interface SentCallRecord {
  id: string;
  number: string;
  direction: CallDirection | null;
  mode: string | null;
  agentId: string | null;
  // The local status the Sent status maps to.
  status: CallStatus;
  peerMasked: string | null;
  peerCountry: string | null;
  failureReason: string | null;
  durationSeconds: number | null;
  price: number | null;
  startedAt: string;
  endedAt: string | null;
}

export interface TenantUsage {
  calls: number;
  completed: number;
  failed: number;
  // Calls the callback turned away, whatever the reason.
  rejected: number;
  // Calls that hit the tenant's own limits: the callback's concurrent_limit and country_not_allowed, and Sent's agent_busy.
  limitHits: number;
  // Calls Sent refused at the account wide cap, reason concurrent_call_limit. These are not the tenant's doing.
  accountCapHits: number;
  seconds: number;
  // As Sent reports it. The currency is not stated.
  price: number;
}

export const EMPTY_USAGE: TenantUsage = { calls: 0, completed: 0, failed: 0, rejected: 0, limitHits: 0, accountCapHits: 0, seconds: 0, price: 0 };

export interface UnattributedEvent {
  eventId: string;
  accountId: string | null;
  event: string;
  receivedAt: string;
  reason: string;
  body: string;
}

export interface Store {
  insertTenant(tenant: NewTenant, now: Date): Promise<TenantRow>;
  getTenant(id: string): Promise<TenantRow | undefined>;
  getTenantByProfile(profileId: string): Promise<TenantRow | undefined>;
  getTenantByNumber(number: string): Promise<TenantRow | undefined>;
  listTenants(): Promise<TenantRow[]>;
  updateTenant(id: string, patch: TenantPatch, now: Date): Promise<TenantRow | undefined>;
  // Removes the tenant and its calls. Returns false when there was no such tenant.
  deleteTenant(id: string): Promise<boolean>;

  // Decides one call under a per tenant lock, so two calls arriving together cannot both take the last slot.
  admitCall(input: AdmitInput, decide: Decide): Promise<Admission>;
  // Stores how long the callback took to decide the call. Only a call that has a decision and no time yet takes it, so a repeated question keeps the first.
  recordDecisionMs(tenantId: string, callId: string, milliseconds: number): Promise<void>;
  // Records the event id and applies the event in one transaction. A second delivery of the same event id changes nothing.
  applyCallEvent(eventId: string, tenantId: string, event: CallEvent, now: Date): Promise<EventOutcome>;
  // Calls that count against the limit now.
  countLive(tenantId: string, now: Date, staleAfterSeconds: number): Promise<number>;
  liveByTenant(now: Date): Promise<Map<string, number>>;
  // Closes the live calls of a tenant that Sent's list of the number's calls no longer holds. `listedIds` are the calls the list held,
  // `coveredFrom` is the start time of the oldest call in the list (null when the list was complete), and only a call that started
  // at or after `coveredFrom` and before `olderThan` is closed, so a call the list could not have reached is never judged.
  // A closed call is `failed` with the reason `lost_track`. Returns how many were closed.
  settleUnlisted(tenantId: string, scope: { number: string; listedIds: string[]; coveredFrom: string | null; olderThan: Date }, now: Date): Promise<number>;
  // Newest first. Always scoped to one tenant.
  listCalls(tenantId: string, options: { limit: number; status?: CallStatus }): Promise<CallRow[]>;
  getCall(tenantId: string, callId: string): Promise<CallRow | undefined>;
  upsertSentCalls(tenantId: string, records: SentCallRecord[], now: Date): Promise<number>;
  usage(tenantId: string, since: Date): Promise<TenantUsage>;
  usageByTenant(since: Date): Promise<Map<string, TenantUsage>>;

  recordUnattributed(entry: UnattributedEvent): Promise<void>;
  listUnattributed(limit: number): Promise<UnattributedEvent[]>;
  pruneEvents(before: Date): Promise<void>;
  close(): Promise<void>;
}

export const isUniqueViolation = (err: unknown) => err instanceof Error && (err.message.includes('UNIQUE') || (err as { code?: string }).code === '23505');

export async function openStore(config: Pick<Config, 'databaseUrl' | 'databasePath' | 'databasePoolMax'>): Promise<Store> {
  if (config.databaseUrl) {
    const { PostgresStore } = await import('./postgres-store');
    return PostgresStore.connect(config.databaseUrl, config.databasePoolMax);
  }
  const { SqliteStore } = await import('./sqlite-store');
  return new SqliteStore(config.databasePath);
}
