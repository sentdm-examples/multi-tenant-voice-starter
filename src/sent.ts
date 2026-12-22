import { randomBytes, randomUUID } from 'node:crypto';
import SentDm from '@sentdm/sentdm';
import type { Call } from '@sentdm/sentdm/resources/voice/calls/calls';
import type { VoiceAgent } from '@sentdm/sentdm/resources/voice/agents';
import { isNoChange } from './errors';
import { countryOf, maskNumber } from './countries';
import type { TenantLimits } from './policy';
import type { BillingMode, CallStatus, SentCallRecord } from './store';

// The only file that imports the Sent SDK. Everything else in the app talks to the two interfaces below.
//
// OrganizationApi acts as the organization: profiles, webhooks and the account. ProfileApi acts for one tenant. Its profile
// id is bound when the object is created, so a caller cannot make a voice request for a tenant without its x-profile-id header.

export interface VoiceAgentSpec {
  name: string;
  greeting: string | null;
  // wss:// address Sent connects to for each call. Null means the agent connects in to Sent with an API key.
  websocketUrl: string | null;
  // A human desk. Used as the only transfer target and as the fallback when the agent cannot take a call.
  forwardNumber: string | null;
  limits: TenantLimits;
}

export interface SentAgent {
  id: string;
  // Shown once, when the agent is created. Null on every later read.
  signingSecret: string | null;
  limits: TenantLimits;
}

export interface SentVoiceNumber {
  number: string;
  // ACTIVE or INACTIVE
  status: string;
  // agent, agent_pending, callback or none
  routesTo: string;
  agentId: string | null;
  callbackUrl: string | null;
}

export interface AddNumberInput {
  // A number the profile already holds, in E.164. Leave out to be given a new US number.
  number: string | null;
  areaCode: string | null;
  callbackUrl: string;
  agentId: string | null;
  idempotencyKey: string;
}

export interface CallbackTestResult {
  outcome: string;
  message: string | null;
}

export interface CreateProfileInput {
  name: string;
  billing: BillingMode;
  idempotencyKey: string;
}

export interface CreatedProfile {
  profileId: string;
}

export interface OrganizationWebhook {
  id: string;
  url: string;
  eventTypes: string[];
  // Whether the organization's sender profiles also deliver their events through it.
  inheritable: boolean;
  active: boolean;
}

export interface OrganizationApi {
  createProfile(input: CreateProfileInput): Promise<CreatedProfile>;
  // A profile that is already gone counts as deleted.
  deleteProfile(profileId: string): Promise<void>;
  me(): Promise<{ name: string | null }>;
  listWebhooks(): Promise<OrganizationWebhook[]>;
  // Registers one webhook for call events that every sender profile also delivers through. The secret is shown once.
  createCallWebhook(input: { url: string; idempotencyKey: string }): Promise<{ id: string; signingSecret: string | null }>;
}

export interface ProfileApi {
  readonly profileId: string;
  createAgent(spec: VoiceAgentSpec, idempotencyKey: string): Promise<SentAgent>;
  // Sends only what is given. `limits` is always sent whole, because Sent resets the keys that a partial object leaves out.
  updateAgent(agentId: string, change: Partial<VoiceAgentSpec>): Promise<SentAgent>;
  getAgent(agentId: string): Promise<SentAgent | null>;
  // An agent that is already gone counts as deleted.
  deleteAgent(agentId: string): Promise<void>;
  // The callback secret is shown once, here and when it is rotated.
  addVoiceNumber(input: AddNumberInput): Promise<SentVoiceNumber & { callbackSecret: string }>;
  getVoiceNumber(number: string): Promise<SentVoiceNumber | null>;
  setVoiceNumber(number: string, change: { status?: 'ACTIVE' | 'INACTIVE'; agentId?: string | null; callbackUrl?: string }): Promise<SentVoiceNumber>;
  rotateCallbackSecret(number: string): Promise<string>;
  testCallback(number: string): Promise<CallbackTestResult>;
  // Recent calls of this tenant, newest first, at most `limit`.
  // `timeoutMs`, when given, bounds the request and turns retries off, for a caller that has little time.
  listCalls(options: { number: string; limit: number; timeoutMs?: number }): Promise<SentCallRecord[]>;
  // A short lived token for one app user, bound to one of the tenant's numbers. Sent binds the identity to the number given here,
  // and calls the identity places go out from it and are asked about on its callback. Never sent to a browser together with the key.
  mintVoiceToken(input: VoiceTokenInput): Promise<VoiceToken>;
}

export interface VoiceTokenInput {
  identity: string;
  number: string;
  ttlSeconds: number;
}

export interface VoiceToken {
  // Opaque. Handed to the browser SDK unchanged.
  token: string;
  identity: string;
  number: string;
  expiresAt: string;
}

export interface Sent {
  organization: OrganizationApi;
  forProfile(profileId: string): ProfileApi;
}

export const SANDBOX_PROFILE_PREFIX = 'sandbox-';
const PAGE_SIZE = 50;
export const MAX_LISTED_WEBHOOKS = 200;
export const MAX_LISTED_CALLS = 500;

const toLimits = (limits: VoiceAgent['limits']): TenantLimits => ({
  maxConcurrentCalls: limits?.max_concurrent_calls ?? 10,
  allowedCountries: limits?.allowed_countries ?? null,
  maxCallSeconds: limits?.max_call_seconds ?? 3600,
});

const toAgent = (agent: VoiceAgent | null | undefined): SentAgent => {
  if (!agent?.id) throw new Error('Sent accepted the request without an agent id');
  return { id: agent.id, signingSecret: agent.signing_secret ?? null, limits: toLimits(agent.limits) };
};

const limitsBody = (limits: TenantLimits) => ({
  max_call_seconds: limits.maxCallSeconds,
  max_concurrent_calls: limits.maxConcurrentCalls,
  // null clears the list, which means every country.
  allowed_countries: limits.allowedCountries,
});

const numberParty = (value: string) => ({ kind: 'number', value });

// Sent requires `short_name` on a sender profile: 3 to 11 characters of letters, digits and spaces, with at least one letter. It is the
// SMS sender id, which a voice tenant never uses, so it is derived from the tenant name. Two profiles may share one.
export function shortNameOf(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 11).trim();
  return cleaned.length >= 3 && /[A-Za-z]/.test(cleaned) ? cleaned : 'Tenant';
}

// Everything the agent needs is sent explicitly. `hangup` ends a call. `transfer` is only allowed with a target, and the only
// target is the tenant's own desk. The tenant's agent can reach no other number.
const agentBody = (spec: Partial<VoiceAgentSpec>) => ({
  ...(spec.name !== undefined && { name: spec.name }),
  ...(spec.greeting !== undefined && { greeting: spec.greeting }),
  ...(spec.websocketUrl !== undefined && { websocket_url: spec.websocketUrl }),
  ...(spec.forwardNumber !== undefined && {
    tools: spec.forwardNumber ? ['hangup', 'transfer'] : ['hangup'],
    transfer_targets: spec.forwardNumber ? [numberParty(spec.forwardNumber)] : null,
    fallback: spec.forwardNumber ? numberParty(spec.forwardNumber) : null,
  }),
  ...(spec.limits !== undefined && { limits: limitsBody(spec.limits) }),
});

const SENT_STATUS: Record<string, CallStatus> = {
  INITIATED: 'initiated',
  RINGING: 'initiated',
  ANSWERED: 'answered',
  COMPLETED: 'completed',
  FAILED: 'failed',
  NO_ANSWER: 'failed',
  REJECTED: 'failed',
};

// The party that is not the tenant's number: the caller on an inbound call, the dialed number on an outbound one.
export function toCallRecord(call: Call): SentCallRecord | null {
  if (!call.id || !call.number) return null;
  const direction = call.direction === 'inbound' || call.direction === 'outbound' ? call.direction : null;
  const peer = direction === 'inbound' ? call.from : call.to;
  const peerNumber = peer?.kind === 'number' && typeof peer.value === 'string' ? peer.value : null;
  return {
    id: call.id,
    number: call.number,
    direction,
    mode: call.mode ?? null,
    agentId: call.agent_id ?? null,
    status: SENT_STATUS[(call.status ?? '').toUpperCase()] ?? 'initiated',
    peerMasked: peerNumber ? maskNumber(peerNumber) || null : null,
    peerCountry: peerNumber ? countryOf(peerNumber) : null,
    failureReason: call.failure_reason ?? null,
    durationSeconds: call.duration_seconds ?? null,
    price: call.price ?? null,
    startedAt: call.started_at ?? new Date(0).toISOString(),
    endedAt: call.ended_at ?? null,
  };
}

const toNumber = (n: { number?: string; status?: string; routes_to?: string; agent_id?: string | null; callback_url?: string | null } | null | undefined): SentVoiceNumber => {
  if (!n?.number) throw new Error('Sent answered without a voice number');
  return { number: n.number, status: n.status ?? 'ACTIVE', routesTo: n.routes_to ?? 'none', agentId: n.agent_id ?? null, callbackUrl: n.callback_url ?? null };
};

// In sandbox mode Sent creates nothing, so a sandbox profile does not exist there. Every request for one is answered here
// with plausible data and nothing goes to Sent. The profile itself is validated by Sent, because its create call accepts `sandbox`.
function sandboxProfile(profileId: string): ProfileApi {
  const agents = new Map<string, TenantLimits>();
  const numbers = new Map<string, SentVoiceNumber>();
  return {
    profileId,
    async createAgent(spec) {
      const id = `agent_${randomUUID()}`;
      agents.set(id, spec.limits);
      return { id, signingSecret: `whsec_${randomBytes(32).toString('base64')}`, limits: spec.limits };
    },
    async updateAgent(agentId, change) {
      const limits = change.limits ?? agents.get(agentId);
      if (!limits) throw new SentDm.NotFoundError(404, { error: { code: 'RESOURCE_013', message: 'Voice agent not found' } }, 'Not found', new Headers());
      agents.set(agentId, limits);
      return { id: agentId, signingSecret: null, limits };
    },
    async getAgent(agentId) {
      const limits = agents.get(agentId);
      return limits ? { id: agentId, signingSecret: null, limits } : null;
    },
    async deleteAgent(agentId) {
      agents.delete(agentId);
    },
    async addVoiceNumber(input) {
      const number = input.number ?? `+1${input.areaCode ?? '212'}5550100`;
      const created = { number, status: 'ACTIVE', routesTo: input.agentId ? 'agent_pending' : 'callback', agentId: input.agentId, callbackUrl: input.callbackUrl };
      numbers.set(number, created);
      return { ...created, callbackSecret: `whsec_${randomBytes(32).toString('base64')}` };
    },
    async getVoiceNumber(number) {
      return numbers.get(number) ?? null;
    },
    async setVoiceNumber(number, change) {
      const current = numbers.get(number);
      if (!current) throw new SentDm.NotFoundError(404, { error: { code: 'RESOURCE_013', message: 'Voice number not found' } }, 'Not found', new Headers());
      const next = {
        ...current,
        ...(change.status && { status: change.status }),
        ...(change.callbackUrl && { callbackUrl: change.callbackUrl }),
        ...(change.agentId !== undefined && { agentId: change.agentId, routesTo: change.agentId ? 'agent' : 'callback' }),
      };
      numbers.set(number, next);
      return next;
    },
    async rotateCallbackSecret() {
      return `whsec_${randomBytes(32).toString('base64')}`;
    },
    async testCallback() {
      return { outcome: 'ok', message: null };
    },
    async listCalls() {
      return [];
    },
    async mintVoiceToken(input) {
      return { token: `vt_sandbox_${randomBytes(24).toString('base64url')}`, identity: input.identity, number: input.number, expiresAt: new Date(Date.now() + input.ttlSeconds * 1000).toISOString() };
    },
  };
}

export function createSent(config: { sandbox: boolean }, client: SentDm = new SentDm({ timeout: 15_000 })): Sent {
  const { sandbox } = config;

  const organization: OrganizationApi = {
    async createProfile(input) {
      const { data: body } = await client.senderProfiles
        .create({
          name: input.name,
          short_name: shortNameOf(input.name),
          // Billing is sent only when the organization pays. Without it the profile pays first and the organization covers what its
          // balance cannot.
          ...(input.billing === 'organization' && { billing: { inherit: true } }),
          sandbox,
          'Idempotency-Key': input.idempotencyKey,
        })
        .withResponse();
      // The answer also holds a one time api_key. It is never read, stored or logged: this app calls Sent with the
      // organization key and an x-profile-id header.
      // In sandbox mode Sent answers 201 with an id and a placeholder key, and creates nothing: that id does not exist, and every
      // request that carries it as x-profile-id answers 404. A sandbox profile gets a stand in id that never reaches Sent.
      if (sandbox) return { profileId: `${SANDBOX_PROFILE_PREFIX}${randomUUID()}` };
      const id = body.data?.id;
      if (id) return { profileId: id };
      throw new Error('Sent accepted the request without a profile id');
    },

    async deleteProfile(profileId) {
      // Sent's delete ignores sandbox and always runs, so a sandbox profile, which never existed there, is not sent.
      if (profileId.startsWith(SANDBOX_PROFILE_PREFIX)) return;
      try {
        await client.senderProfiles.delete(profileId);
      } catch (err) {
        if (!(err instanceof SentDm.NotFoundError)) throw err;
      }
    },

    async me() {
      const account = (await client.me.retrieve()).data;
      return { name: account?.name ?? null };
    },

    async listWebhooks() {
      const found: OrganizationWebhook[] = [];
      for await (const webhook of client.webhooks.list({ page_size: PAGE_SIZE })) {
        if (webhook.endpoint_url) {
          found.push({
            id: webhook.id ?? '',
            url: webhook.endpoint_url,
            eventTypes: webhook.event_types ?? [],
            inheritable: webhook.is_inheritable === true,
            active: webhook.is_active !== false,
          });
        }
        if (found.length >= MAX_LISTED_WEBHOOKS) break;
      }
      return found;
    },

    async createCallWebhook(input) {
      const created = (
        await client.webhooks.create({
          display_name: 'Voice platform call events',
          endpoint_url: input.url,
          event_types: ['call'],
          is_inheritable: true,
          sandbox,
          'Idempotency-Key': input.idempotencyKey,
        })
      ).data;
      return { id: created?.id ?? '', signingSecret: created?.signing_secret ?? null };
    },
  };

  return {
    organization,
    forProfile(profileId) {
      if (sandbox && profileId.startsWith(SANDBOX_PROFILE_PREFIX)) return sandboxProfile(profileId);
      const scope = { 'x-profile-id': profileId };
      const notFound = (err: unknown) => {
        if (err instanceof SentDm.NotFoundError) return null;
        throw err;
      };
      return {
        profileId,

        async createAgent(spec, idempotencyKey) {
          const response = await client.voice.agents.create({
            ...agentBody(spec),
            session_type: 'text',
            sandbox,
            'Idempotency-Key': idempotencyKey,
            ...scope,
          });
          return toAgent(response.data);
        },

        async updateAgent(agentId, change) {
          try {
            const response = await client.voice.agents.update(agentId, { ...agentBody(change), sandbox, ...scope });
            return toAgent(response.data);
          } catch (err) {
            if (!isNoChange(err)) throw err;
            return toAgent((await client.voice.agents.retrieve(agentId, scope)).data);
          }
        },

        async getAgent(agentId) {
          try {
            return toAgent((await client.voice.agents.retrieve(agentId, scope)).data);
          } catch (err) {
            return notFound(err);
          }
        },

        async deleteAgent(agentId) {
          try {
            await client.voice.agents.delete(agentId, { sandbox, ...scope });
          } catch (err) {
            notFound(err);
          }
        },

        async addVoiceNumber(input) {
          const response = await client.channels.voice.create({
            // number and area_code cannot be sent together. Leaving both out asks for a new US number anywhere in the country.
            ...(input.number ? { number: input.number } : input.areaCode ? { area_code: input.areaCode } : {}),
            callback_url: input.callbackUrl,
            ...(input.agentId && { agent_id: input.agentId }),
            sandbox,
            'Idempotency-Key': input.idempotencyKey,
            ...scope,
          });
          const secret = response.data?.callback_secret;
          if (!secret) throw new Error('Sent accepted the number without a callback secret');
          return { ...toNumber(response.data), callbackSecret: secret };
        },

        async getVoiceNumber(number) {
          try {
            return toNumber((await client.channels.voice.retrieve(number, scope)).data);
          } catch (err) {
            return notFound(err);
          }
        },

        async setVoiceNumber(number, change) {
          const response = await client.channels.voice.update(number, {
            ...(change.status && { status: change.status }),
            ...(change.agentId !== undefined && { agent_id: change.agentId }),
            ...(change.callbackUrl && { callback_url: change.callbackUrl }),
            sandbox,
            ...scope,
          });
          return toNumber(response.data);
        },

        async rotateCallbackSecret(number) {
          const secret = (await client.channels.voice.rotateSecret(number, { sandbox, ...scope })).data?.callback_secret;
          if (!secret) throw new Error('Sent rotated the secret without returning it');
          return secret;
        },

        async testCallback(number) {
          const result = (await client.channels.voice.test(number, { sandbox, ...scope })).data;
          return { outcome: result?.outcome ?? 'unknown', message: result?.error?.message ?? null };
        },

        async mintVoiceToken(input) {
          const minted = (await client.voice.tokens.create({ identity: input.identity, number: input.number, ttl: input.ttlSeconds, sandbox, ...scope })).data;
          if (!minted?.token) throw new Error('Sent accepted the request without a voice token');
          return { token: minted.token, identity: minted.identity ?? input.identity, number: minted.number ?? input.number, expiresAt: minted.expires_at ?? '' };
        },

        async listCalls({ number, limit, timeoutMs }) {
          const found: SentCallRecord[] = [];
          const request = timeoutMs === undefined ? undefined : { timeout: timeoutMs, maxRetries: 0 };
          for await (const call of client.voice.calls.list({ number, page_size: Math.min(PAGE_SIZE, limit), ...scope }, request)) {
            const record = toCallRecord(call);
            if (record) found.push(record);
            if (found.length >= Math.min(limit, MAX_LISTED_CALLS)) break;
          }
          return found;
        },
      };
    },
  };
}
