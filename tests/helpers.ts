import { randomBytes } from 'node:crypto';
import SentDm from '@sentdm/sentdm';
import { createApi } from '../src/api';
import { createCallback } from '../src/callback';
import { createLiveSync, type LiveSyncOptions } from '../src/live-sync';
import type { Config } from '../src/config';
import type { TenantLimits } from '../src/policy';
import { createSecretBox } from '../src/secrets';
import type {
  AddNumberInput,
  CallbackTestResult,
  CreateProfileInput,
  ProfileApi,
  Sent,
  SentAgent,
  SentVoiceNumber,
  VoiceAgentSpec,
  VoiceToken,
  VoiceTokenInput,
} from '../src/sent';
import { signPayload } from '../src/signature';
import type { SentCallRecord, Store } from '../src/store';
import { createTenants } from '../src/tenants';
import { createWebhook } from '../src/webhook';
import { openTestStore } from './store-open';

export const OPERATOR_PASSWORD = 'operator-test-passphrase';
export const SESSION_SECRET = 'test-session-secret-0123456789-abcdefghijklmnop';
export const SECRETS_KEY = 'test-secrets-key-0123456789-abcdefghijklmnopqr';
// A secret that is made at run time, so that no source line holds a literal that looks like a real signing secret.
export const fakeSecret = (name: string) => `whsec_${Buffer.from(name).toString('base64')}`;
export const WEBHOOK_SECRET = `whsec_${Buffer.from('webhook-secret-for-tests-0123456789').toString('base64')}`;
export const PUBLIC_URL = 'https://voice.example.com';

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    port: 3000,
    sentApiKeySet: true,
    webhookSecrets: [WEBHOOK_SECRET],
    sandbox: false,
    operatorPassword: OPERATOR_PASSWORD,
    sessionSecret: SESSION_SECRET,
    secretsKey: SECRETS_KEY,
    platformName: 'Northwind Voice',
    databasePath: ':memory:',
    databaseUrl: '',
    databasePoolMax: 5,
    trustProxy: false,
    publicBaseUrl: PUBLIC_URL,
    defaultMaxConcurrentCalls: 3,
    defaultAllowedCountries: ['US'],
    defaultMaxCallSeconds: 3600,
    accountCallCap: 50,
    ...overrides,
  };
}

export interface RecordedRequest {
  op: string;
  // The sender profile the request was made for. Null for a request made as the organization.
  profileId: string | null;
  args: Record<string, unknown>;
}

const notFound = () => new SentDm.NotFoundError(404, { error: { code: 'RESOURCE_013', message: 'Not found' } }, 'Not found', new Headers());

// An in memory stand in for the two Sent interfaces. It records every request with the profile it was made for, so a test can
// assert that no voice request went out without an x-profile-id, and it can be told to fail the next request of one kind.
export class FakeSent implements Sent {
  readonly requests: RecordedRequest[] = [];
  readonly profiles = new Set<string>();
  readonly agents = new Map<string, { profileId: string; limits: TenantLimits; spec: VoiceAgentSpec }>();
  readonly numbers = new Map<string, SentVoiceNumber & { profileId: string; secret: string }>();
  readonly calls: SentCallRecord[] = [];
  // Makes every listCalls answer this many milliseconds late, to try a read that overruns its budget.
  listDelayMs = 0;
  readonly failures = new Map<string, unknown>();
  readonly idempotent = new Map<string, unknown>();
  private serial = 0;

  failNext(op: string, error: unknown = new SentDm.InternalServerError(500, { error: { message: 'boom' } }, 'boom', new Headers())) {
    this.failures.set(op, error);
  }

  private record(op: string, profileId: string | null, args: Record<string, unknown> = {}) {
    this.requests.push({ op, profileId, args });
    const failure = this.failures.get(op);
    if (failure) {
      this.failures.delete(op);
      throw failure;
    }
  }

  ofOp(op: string) {
    return this.requests.filter((request) => request.op === op);
  }

  // A request that carries an idempotency key answers the same way every time it is repeated, as Sent does for 24 hours.
  private once<T>(key: string, make: () => T): T {
    if (this.idempotent.has(key)) return this.idempotent.get(key) as T;
    const made = make();
    this.idempotent.set(key, made);
    return made;
  }

  organization = {
    createProfile: async (input: CreateProfileInput) => {
      this.record('createProfile', null, { ...input });
      return this.once(`profile:${input.idempotencyKey}`, () => {
        const profileId = `profile-${++this.serial}`;
        this.profiles.add(profileId);
        return { profileId };
      });
    },
    deleteProfile: async (profileId: string) => {
      this.record('deleteProfile', null, { profileId });
      this.profiles.delete(profileId);
    },
    me: async () => ({ name: 'Northwind' }),
    listWebhooks: async () => {
      this.record('listWebhooks', null);
      return this.webhooks;
    },
    createCallWebhook: async (input: { url: string; idempotencyKey: string }) => {
      this.record('createCallWebhook', null, { ...input });
      this.webhooks.push({ id: 'wh_1', url: input.url, eventTypes: ['call'], inheritable: true, active: true });
      return { id: 'wh_1', signingSecret: WEBHOOK_SECRET };
    },
  };

  webhooks: { id: string; url: string; eventTypes: string[]; inheritable: boolean; active: boolean }[] = [];

  forProfile(profileId: string): ProfileApi {
    const rec = (op: string, args: Record<string, unknown> = {}) => this.record(op, profileId, args);
    const own = <T extends { profileId: string }>(row: T | undefined): T | undefined => (row && row.profileId === profileId ? row : undefined);
    return {
      profileId,
      createAgent: async (spec: VoiceAgentSpec, idempotencyKey: string): Promise<SentAgent> => {
        rec('createAgent', { spec, idempotencyKey });
        return this.once(`agent:${profileId}:${idempotencyKey}`, () => {
          const id = `agent_${++this.serial}`;
          this.agents.set(id, { profileId, limits: spec.limits, spec });
          return { id, signingSecret: `whsec_${randomBytes(8).toString('base64')}`, limits: spec.limits };
        });
      },
      updateAgent: async (agentId: string, change: Partial<VoiceAgentSpec>): Promise<SentAgent> => {
        rec('updateAgent', { agentId, change });
        const agent = own(this.agents.get(agentId));
        if (!agent) throw notFound();
        if (change.limits) agent.limits = change.limits;
        agent.spec = { ...agent.spec, ...change };
        return { id: agentId, signingSecret: null, limits: agent.limits };
      },
      getAgent: async (agentId: string) => {
        rec('getAgent', { agentId });
        const agent = own(this.agents.get(agentId));
        return agent ? { id: agentId, signingSecret: null, limits: agent.limits } : null;
      },
      deleteAgent: async (agentId: string) => {
        rec('deleteAgent', { agentId });
        this.agents.delete(agentId);
      },
      addVoiceNumber: async (input: AddNumberInput) => {
        rec('addVoiceNumber', { ...input });
        return this.once(`number:${profileId}:${input.idempotencyKey}`, () => {
          const number = input.number ?? `+1212555${String(100 + ++this.serial).padStart(4, '0')}`;
          const secret = `whsec_${randomBytes(24).toString('base64')}`;
          const row = { number, status: 'ACTIVE', routesTo: input.agentId ? 'agent_pending' : 'callback', agentId: input.agentId, callbackUrl: input.callbackUrl, profileId, secret };
          this.numbers.set(number, row);
          return { ...row, callbackSecret: secret };
        });
      },
      getVoiceNumber: async (number: string) => {
        rec('getVoiceNumber', { number });
        return own(this.numbers.get(number)) ?? null;
      },
      setVoiceNumber: async (number: string, change: { status?: 'ACTIVE' | 'INACTIVE'; agentId?: string | null; callbackUrl?: string }) => {
        rec('setVoiceNumber', { number, change });
        const row = own(this.numbers.get(number));
        if (!row) throw notFound();
        if (change.status) row.status = change.status;
        if (change.agentId !== undefined) {
          row.agentId = change.agentId;
          row.routesTo = change.agentId ? 'agent' : 'callback';
        }
        return row;
      },
      rotateCallbackSecret: async (number: string) => {
        rec('rotateCallbackSecret', { number });
        const row = own(this.numbers.get(number));
        if (!row) throw notFound();
        row.secret = `whsec_${randomBytes(24).toString('base64')}`;
        return row.secret;
      },
      testCallback: async (number: string): Promise<CallbackTestResult> => {
        rec('testCallback', { number });
        return { outcome: 'ok', message: null };
      },
      listCalls: async (options: { number: string; limit: number }) => {
        rec('listCalls', { ...options });
        if (this.listDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.listDelayMs));
        return this.calls.filter((call) => call.number === options.number).slice(0, options.limit);
      },
      mintVoiceToken: async (input: VoiceTokenInput): Promise<VoiceToken> => {
        rec('mintVoiceToken', { ...input });
        const row = own(this.numbers.get(input.number));
        if (!row) throw new SentDm.BadRequestError(400, { error: { code: 'BUSINESS_024', message: 'Phone number is not voice-enabled for this account' } }, 'x', new Headers());
        return { token: `vt_fake_${input.identity}`, identity: input.identity, number: input.number, expiresAt: new Date(input.ttlSeconds * 1000 + 1).toISOString() };
      },
    };
  }
}

export interface TestApp {
  store: Store;
  sent: FakeSent;
  config: Config;
  clock: { now: number };
  tenants: ReturnType<typeof createTenants>;
  api: (req: Request) => Promise<Response>;
  callback: (req: Request) => Promise<Response>;
  webhook: (req: Request) => Promise<Response>;
  secretBox: ReturnType<typeof createSecretBox>;
  close(): Promise<void>;
}

// `sync` tunes the read of Sent's calls that the callback makes at the limit. The answer is not reused by default, so a test sees every read.
export async function createTestApp(overrides: Partial<Config> = {}, sync: LiveSyncOptions = { cacheMs: 0 }): Promise<TestApp> {
  const { store, close } = await openTestStore();
  const config = testConfig(overrides);
  const sent = new FakeSent();
  const clock = { now: Date.parse('2026-12-15T12:00:00Z') };
  const now = () => clock.now;
  let counter = 0;
  const secretBox = createSecretBox(config.secretsKey);
  const tenants = createTenants({ store, sent, config, secretBox, now, random: () => `tenant-${++counter}` });
  return {
    store,
    sent,
    config,
    clock,
    tenants,
    api: createApi({ store, sent, tenants, config, now }),
    callback: createCallback({ store, secretBox, config, now, liveSync: createLiveSync({ store, sent, now }, sync) }),
    webhook: createWebhook({ store, config, now }),
    secretBox,
    close,
  };
}

// The callback secret a tenant's number was given, as Sent holds it.
export const secretOf = (app: TestApp, number: string) => {
  const row = app.sent.numbers.get(number);
  if (!row) throw new Error(`no number ${number}`);
  return row.secret;
};

export const ts = (app: TestApp) => String(Math.floor(app.clock.now / 1000));

export function callbackRequest(app: TestApp, body: unknown, secret: string, options: { signedId?: string; timestamp?: string; headers?: Record<string, string> } = {}): Request {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const signedId = options.signedId ?? 'cb-config-1';
  const timestamp = options.timestamp ?? ts(app);
  return new Request('https://voice.example.com/voice/callback', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-webhook-id': signedId,
      'x-webhook-timestamp': timestamp,
      'x-webhook-signature': signPayload(raw, signedId, timestamp, secret),
      ...options.headers,
    },
    body: raw,
  });
}

let callSerial = 0;
export const newCallId = () => `call_${String(++callSerial).padStart(8, '0')}-0000-4000-8000-000000000001`;

export interface QuestionOptions {
  number: string;
  callId?: string;
  direction?: 'inbound' | 'outbound';
  from?: unknown;
  to?: unknown;
  test?: boolean;
  type?: string;
  version?: string;
}

export function question(options: QuestionOptions) {
  const direction = options.direction ?? 'inbound';
  return {
    type: options.type ?? 'call.request',
    version: options.version ?? '1',
    callId: options.callId ?? newCallId(),
    number: options.number,
    timestamp: '2026-12-15T12:00:00+00:00',
    direction,
    from: options.from ?? (direction === 'inbound' ? { kind: 'number', number: '+12125550142' } : { kind: 'user', identity: 'desk-1' }),
    to: options.to ?? (direction === 'inbound' ? { kind: 'number', number: options.number } : { kind: 'number', number: '+12125550142' }),
    ...(options.test && { test: true }),
  };
}

export async function ask(app: TestApp, body: ReturnType<typeof question>, secret: string) {
  const response = await app.callback(callbackRequest(app, body, secret));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

export interface EventOptions {
  event: string;
  accountId: string;
  callId: string;
  number: string;
  mode?: string;
  agentId?: string;
  duration?: number;
  price?: number;
  reason?: string;
  updatedAt?: string;
}

export function callEvent(options: EventOptions) {
  return {
    field: 'call',
    event: options.event,
    timestamp: options.updatedAt ?? '2026-12-15T12:00:00Z',
    payload: {
      account_id: options.accountId,
      call_id: options.callId,
      channel: 'voice',
      number: options.number,
      mode: options.mode ?? 'inapp',
      ...(options.agentId && { agent_id: options.agentId }),
      updated_at: options.updatedAt ?? '2026-12-15T12:00:00Z',
      ...(options.duration !== undefined && { duration_seconds: options.duration }),
      ...(options.price !== undefined && { price: options.price }),
      ...(options.reason && { reason: options.reason }),
    },
  };
}

let eventSerial = 0;
export const newEventId = () => `msg_${String(++eventSerial).padStart(8, '0')}`;

export function webhookRequest(app: TestApp, body: unknown, options: { id?: string; secret?: string; timestamp?: string; raw?: string; headers?: Record<string, string> } = {}): Request {
  const raw = options.raw ?? JSON.stringify(body);
  const id = options.id ?? newEventId();
  const timestamp = options.timestamp ?? ts(app);
  return new Request('https://voice.example.com/webhooks/sent', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': timestamp,
      'webhook-signature': signPayload(raw, id, timestamp, options.secret ?? WEBHOOK_SECRET),
      ...options.headers,
    },
    body: raw,
  });
}

export async function deliver(app: TestApp, body: unknown, options: Parameters<typeof webhookRequest>[2] = {}) {
  const response = await app.webhook(webhookRequest(app, body, options));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

// Creates a tenant through the service with sensible defaults.
export async function makeTenant(app: TestApp, input: Record<string, unknown> = {}) {
  const created = await app.tenants.create({ name: 'Maple Street Dental', routing: 'agent', forwardNumber: '+12125550199', ...input });
  const tenant = (await app.store.getTenant(created.tenant.id))!;
  return { created, tenant, number: tenant.number!, profileId: tenant.profileId!, secret: secretOf(app, tenant.number!) };
}

export async function operatorCookie(app: TestApp): Promise<string> {
  const response = await app.api(
    new Request('https://voice.example.com/api/operator/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: OPERATOR_PASSWORD }) }),
  );
  const cookie = response.headers.get('set-cookie');
  if (!cookie) throw new Error('no cookie');
  return cookie.split(';')[0] as string;
}

export function apiRequest(path: string, options: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}): Request {
  const method = options.method ?? (options.body === undefined ? 'GET' : 'POST');
  return new Request(`https://voice.example.com${path}`, {
    method,
    headers: { ...(options.body !== undefined && { 'content-type': 'application/json' }), ...(options.cookie && { cookie: options.cookie }), ...options.headers },
    ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
  });
}
