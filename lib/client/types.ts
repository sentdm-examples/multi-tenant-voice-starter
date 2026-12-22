// The JSON the API returns and accepts. The browser code and the server code both import these types.

export type TenantStatus = 'provisioning' | 'ready' | 'needs_attention' | 'failed';
export type Routing = 'agent' | 'callback';
export type BillingMode = 'organization' | 'tenant';
export type CallStatus = 'initiated' | 'answered' | 'completed' | 'failed' | 'rejected';
export type CheckState = 'done' | 'pending' | 'blocked';

export interface ApiErrorBody {
  error: string;
  code?: string;
  fix?: string;
}

export interface LimitsView {
  maxConcurrentCalls: number;
  // null means every country.
  allowedCountries: string[] | null;
  maxCallSeconds: number;
}

export interface PublicConfig {
  platformName: string;
  sandbox: boolean;
  // The address Sent posts call questions to. Null until PUBLIC_BASE_URL is set.
  callbackUrl: string | null;
  accountCallCap: number;
  defaults: LimitsView;
}

export interface UsageView {
  calls: number;
  completed: number;
  failed: number;
  rejected: number;
  limitHits: number;
  accountCapHits: number;
  minutes: number;
  // As reported by Sent. The currency is not stated.
  price: number;
}

export interface Check {
  key: 'profile' | 'agent' | 'number' | 'routing' | 'limits' | 'secret';
  label: string;
  state: CheckState;
  detail: string;
}

export interface TenantSummary {
  id: string;
  name: string;
  status: TenantStatus;
  statusDetail: string;
  routing: Routing;
  billing: BillingMode;
  suspended: boolean;
  profileId: string | null;
  agentId: string | null;
  number: string | null;
  numberStatus: string | null;
  routesTo: string | null;
  forwardNumber: string | null;
  limits: LimitsView;
  // Where the limits are enforced: Sent on the agent, this app on callback questions, or both.
  enforcedBy: 'sent_and_app' | 'app';
  // True when Sent holds the limits that the console shows. False after a failed push or when Sent holds other values.
  limitsInSync: boolean;
  limitsError: string | null;
  live: number;
  usage30d: UsageView;
  createdAt: string;
}

export interface CallView {
  id: string;
  direction: 'inbound' | 'outbound' | null;
  mode: string | null;
  peerCountry: string | null;
  peerMasked: string | null;
  status: CallStatus;
  // Why the call did not connect, as a sentence, or null.
  outcome: string | null;
  decision: 'admitted' | 'rejected' | null;
  decisionReason: string | null;
  // How long this app took to decide the call, in milliseconds, or null when no call question decided it.
  decisionMs: number | null;
  failureReason: string | null;
  agentConnected: boolean;
  durationSeconds: number | null;
  price: number | null;
  startedAt: string;
  endedAt: string | null;
  // True while the call uses one of the tenant's concurrent call slots. Always false for a call that has ended.
  countsAsLive: boolean;
  // For a call that has not ended, why it does or does not count against the limit. Null for a call that has ended.
  liveNote: string | null;
}

export interface TenantDetail extends TenantSummary {
  greeting: string | null;
  websocketUrl: string | null;
  areaCode: string | null;
  callbackUrl: string | null;
  failureReason: string | null;
  checks: Check[];
  calls: CallView[];
  updatedAt: string;
}

export interface TenantTotals {
  tenants: number;
  ready: number;
  needsAttention: number;
  provisioning: number;
  failed: number;
  live: number;
  // The sum of every tenant's max concurrent calls, and the account cap it is measured against.
  committedCalls: number;
  accountCallCap: number;
  usage30d: UsageView;
}

export interface TenantList {
  tenants: TenantSummary[];
  totals: TenantTotals;
}

export interface CreateTenantInput {
  name: string;
  routing: Routing;
  billing?: BillingMode;
  greeting?: string;
  websocketUrl?: string;
  forwardNumber?: string;
  number?: string;
  areaCode?: string;
  maxConcurrentCalls?: number;
  allowedCountries?: string[] | null;
  maxCallSeconds?: number;
}

export interface CreateTenantResult {
  tenant: TenantDetail;
  // Shown once. Null unless the agent is connected to at a websocket address, where it verifies Sent's handshake with it.
  agentSigningSecret: string | null;
}

export interface SetupItem {
  key: 'key' | 'public_url' | 'webhook_secret' | 'webhook';
  label: string;
  state: CheckState;
  detail: string;
  // A command or a place to act, or null when nothing is needed.
  next: string | null;
}

export interface PlatformSetup {
  items: SetupItem[];
  canCreateTenants: boolean;
  sandbox: boolean;
}

export interface CallbackTest {
  outcome: string;
  message: string | null;
}
