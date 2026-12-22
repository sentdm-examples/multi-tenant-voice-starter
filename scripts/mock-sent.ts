import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { countryOf } from '../src/countries';
import { signPayload } from '../src/signature';

// A local stand in for the Sent API and for the Sent voice gateway, for development only. It is not Sent: no call is placed,
// the answers are sample data and the state lives in memory until the process stops. It implements what this app calls, with the
// response envelopes of Sent v3:
//
//   POST   /v3/sender-profiles              create a profile (honors Idempotency-Key)
//   DELETE /v3/sender-profiles/:id          delete a profile, with its agents and numbers (204)
//   GET    /v3/me                           the organization the key belongs to
//   GET    /v3/webhooks                     one webhook for MOCK_WEBHOOK_URL: call events, inheritable
//   POST   /v3/webhooks                     register a webhook
//   POST   /v3/voice/agents                 create an agent for x-profile-id (cap of 20 agents, BUSINESS_031)
//   GET    /v3/voice/agents/:id             read one agent
//   PATCH  /v3/voice/agents/:id             change an agent
//   DELETE /v3/voice/agents/:id             delete an agent (409 CONFLICT_014 while a number routes to it)
//   POST   /v3/channels/voice               turn calls on for a number, or get a new one with area_code
//   GET    /v3/channels/voice/:number       read a voice number
//   PATCH  /v3/channels/voice/:number       status, agent_id, callback_url
//   POST   /v3/channels/voice/:number/rotate-secret
//   POST   /v3/channels/voice/:number/test  posts a signed test question to the callback URL and reports the verdict
//   GET    /v3/voice/calls                  the calls of x-profile-id, newest first
//   POST   /v3/voice/tokens                 a token for an identity bound to one of the profile's numbers (400 BUSINESS_024 otherwise)
//
// The mock also plays the part of the gateway. POST /__mock/calls places a simulated call to a voice number: it posts a signed
// call.request question to the number's callback URL and follows the answer, or hands the call to the agent, and it posts signed
// call.* webhooks to MOCK_WEBHOOK_URL while the call goes on.
//
// Where it differs from the real Sent, on purpose:
//   - It does not buy numbers. A request with area_code gets a made up number such as +14155550101. MOCK_NEW_NUMBERS=blocked answers
//     a request for a new number with 403 BUSINESS_034, as the real account did on 2026-12-15 while auto-charge was off.
//   - It lets a request name any number in E.164 format as the tenant's own. The real Sent answers 400 BUSINESS_022 unless the sender
//     profile itself holds the number, and a profile this app has just created holds none.
//   - It enforces an agent's max_concurrent_calls (the call fails with agent_busy) and the account cap (concurrent_call_limit), which
//     the docs describe. It does not enforce an agent's allowed_countries, because the docs do not say which party is matched.
//   - It checks the rules of the agent and number requests that matter here, not every rule Sent checks.
//   - Calls are short and billing is a flat sample rate.

export const MOCK_ORGANIZATION_NAME = 'Northwind Voice';
export const MOCK_ORGANIZATION_ID = 'org_mock_northwind';
const DEFAULT_PORT = 4010;
const AGENT_CAP = 20;
const DEFAULT_ACCOUNT_CALL_CAP = 50;
const PRICE_PER_MINUTE = 0.007;
const HOST = '127.0.0.1';
const CALLBACK_DEADLINE_MS = 2500;

interface Profile {
  id: string;
  name: string;
  billing: 'inherit' | 'own';
}
interface Agent {
  id: string;
  profileId: string;
  name: string;
  sessionType: string;
  websocketUrl: string | null;
  greeting: string | null;
  tools: string[];
  transferTargets: { kind: string; value: string }[];
  fallback: { kind: string; value: string } | null;
  limits: { max_call_seconds: number; max_concurrent_calls: number; allowed_countries: string[] | null };
  signingSecret: string;
  createdAt: string;
}
interface VoiceNumber {
  number: string;
  profileId: string;
  status: 'ACTIVE' | 'INACTIVE';
  callbackUrl: string | null;
  agentId: string | null;
  // The provider moves a number to an agent on its own clock. The first read after the bind settles it.
  settled: boolean;
  secret: string;
  configId: string;
  createdAt: string;
}
interface Call {
  id: string;
  profileId: string;
  number: string;
  direction: 'inbound' | 'outbound';
  mode: 'inapp' | 'agent';
  agentId: string | null;
  fromNumber: string | null;
  toNumber: string | null;
  status: 'INITIATED' | 'ANSWERED' | 'COMPLETED' | 'FAILED';
  failureReason: string | null;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number | null;
  price: number | null;
  // A call the mock leaves out of GET /v3/voice/calls, to try a call that Sent no longer lists.
  unlisted?: boolean;
}
interface Webhook {
  id: string;
  endpointUrl: string;
  eventTypes: string[];
  inheritable: boolean;
  active: boolean;
  secret: string;
}

export interface MockOptions {
  port: number;
  webhookUrl: string;
  webhookSecret: string;
  accountCallCap: number;
  // 'blocked' answers a request for a new number with 403 BUSINESS_034, as the real account did while auto-charge was off.
  newNumbers: 'available' | 'blocked';
  log: (line: string) => void;
  now: () => number;
}

export interface MockSent {
  server: Server;
  port: number;
  url: string;
  close(): Promise<void>;
  state: { profiles: Map<string, Profile>; agents: Map<string, Agent>; numbers: Map<string, VoiceNumber>; calls: Map<string, Call>; webhooks: Map<string, Webhook> };
  // How GET /v3/voice/calls behaves, for a test to make it fail or answer late. `requests` counts the reads.
  callList: { fail: boolean; delayMs: number; requests: number };
}

const envelope = (data: unknown, extra: Record<string, unknown> = {}) => ({
  success: true,
  data,
  error: null,
  meta: { request_id: `req_${randomBytes(5).toString('hex')}`, timestamp: new Date().toISOString(), version: 'v3' },
  ...extra,
});

const failure = (status: number, code: string, message: string, details?: Record<string, string[]>) => ({
  status,
  body: { success: false, status, error: { code, message, ...(details && { details }), doc_url: 'https://docs.sent.dm/reference/api/error-catalog' }, meta: { request_id: `req_${randomBytes(5).toString('hex')}`, timestamp: new Date().toISOString(), version: 'v3' } },
});

type Reply = { status: number; body?: unknown };
const ok = (data: unknown, status = 200): Reply => ({ status, body: envelope(data) });

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const rec = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
const E164 = /^\+[1-9]\d{6,14}$/;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function createMock(partial: Partial<MockOptions> = {}): MockSent {
  const options: MockOptions = {
    port: DEFAULT_PORT,
    webhookUrl: '',
    webhookSecret: '',
    accountCallCap: DEFAULT_ACCOUNT_CALL_CAP,
    newNumbers: 'available',
    log: () => undefined,
    now: Date.now,
    ...partial,
  };
  const profiles = new Map<string, Profile>();
  const agents = new Map<string, Agent>();
  const numbers = new Map<string, VoiceNumber>();
  const calls = new Map<string, Call>();
  const webhooks = new Map<string, Webhook>();
  const idempotent = new Map<string, Reply>();
  const timers = new Set<NodeJS.Timeout>();
  let serial = 100;
  let appBase = options.webhookUrl;

  if (options.webhookUrl) {
    webhooks.set('wh_mock', { id: 'wh_mock', endpointUrl: options.webhookUrl, eventTypes: ['call'], inheritable: true, active: true, secret: options.webhookSecret });
  }

  const profileOf = (req: IncomingMessage): Profile | Reply | null => {
    const id = req.headers['x-profile-id'];
    if (typeof id !== 'string' || id === '') return null;
    return profiles.get(id) ?? failure(404, 'RESOURCE_013', 'Profile not found.');
  };
  const isReply = (value: unknown): value is Reply => typeof value === 'object' && value !== null && 'status' in value;

  const agentJson = (agent: Agent, secret = false) => ({
    id: agent.id,
    name: agent.name,
    session_type: agent.sessionType,
    websocket_url: agent.websocketUrl,
    speech: { setting: 'standard', voice: 'emma', language: 'en-US' },
    audio: null,
    greeting: agent.greeting,
    tools: agent.tools,
    transfer_targets: agent.transferTargets,
    fallback: agent.fallback,
    limits: agent.limits,
    transcripts: { store: false, retention_days: 30 },
    ...(secret && { signing_secret: agent.signingSecret }),
    created_at: agent.createdAt,
    updated_at: null,
  });

  const routesTo = (n: VoiceNumber) => (n.agentId ? (n.settled ? 'agent' : 'agent_pending') : n.callbackUrl ? 'callback' : 'none');
  const numberJson = (n: VoiceNumber) => ({
    number: n.number,
    status: n.status,
    default_for_app_calls: true,
    callback_url: n.callbackUrl,
    agent_id: n.agentId,
    routes_to: routesTo(n),
    created_at: n.createdAt,
    updated_at: n.createdAt,
  });

  // The rules of POST and PATCH /v3/voice/agents that this app can trip over, with the messages Sent gives.
  function checkAgent(body: Record<string, unknown>, current?: Agent): { value: Omit<Agent, 'id' | 'profileId' | 'signingSecret' | 'createdAt'> } | Reply {
    const details: Record<string, string[]> = {};
    const name = body.name !== undefined ? str(body.name) : (current?.name ?? null);
    if (!name || name.length > 100) details.name = ['Use 1 to 100 characters.'];
    const sessionType = (str(body.session_type) ?? current?.sessionType ?? '').toLowerCase();
    if (sessionType !== 'text' && sessionType !== 'audio') details.session_type = ['Must be text or audio.'];
    const websocketUrl = body.websocket_url !== undefined ? str(body.websocket_url) : (current?.websocketUrl ?? null);
    if (websocketUrl && !/^wss:\/\/[^/@\s]+/.test(websocketUrl)) details.websocket_url = ['Must be an absolute wss:// URL without credentials.'];
    const greeting = body.greeting !== undefined ? str(body.greeting) : (current?.greeting ?? null);
    if (greeting && greeting.length > 4096) details.greeting = ['Use at most 4,096 characters.'];
    let tools = current?.tools ?? ['hangup'];
    if (body.tools !== undefined) {
      const list = Array.isArray(body.tools) ? body.tools : body.tools === null ? ['hangup'] : null;
      if (!list) details.tools = ['Must be a list.'];
      else {
        tools = [];
        list.forEach((tool, i) => {
          if (typeof tool !== 'string' || !['transfer', 'hangup', 'send_dtmf', 'hold'].includes(tool)) details[`tools[${i}]`] = ['Must be one of transfer, hangup, send_dtmf, hold.'];
          else if (!tools.includes(tool)) tools.push(tool);
        });
      }
    }
    let transferTargets = current?.transferTargets ?? [];
    if (body.transfer_targets !== undefined) {
      transferTargets = [];
      for (const target of Array.isArray(body.transfer_targets) ? body.transfer_targets : []) {
        const t = rec(target);
        if (t.kind === 'number' && typeof t.value === 'string' && E164.test(t.value)) transferTargets.push({ kind: 'number', value: t.value });
        else details.transfer_targets = ['Each target needs a kind and a value; a number must be in E.164 format.'];
      }
    }
    if (tools.includes('transfer') && transferTargets.length === 0) details.transfer_targets = ['Required when tools includes transfer: name at least one target.'];
    let fallback = current?.fallback ?? null;
    if (body.fallback !== undefined) {
      const f = rec(body.fallback);
      if (body.fallback === null) fallback = null;
      else if (f.kind === 'number' && typeof f.value === 'string' && E164.test(f.value)) fallback = { kind: 'number', value: f.value };
      else details.fallback = ['A fallback is a number in E.164 format.'];
    }
    let limits = current?.limits ?? { max_call_seconds: 3600, max_concurrent_calls: 10, allowed_countries: null };
    if (body.limits !== undefined) {
      // A limits object replaces the stored one whole. A key left out returns to its default.
      const l = (body.limits ?? {}) as Record<string, unknown>;
      const seconds = l.max_call_seconds ?? 3600;
      const concurrent = l.max_concurrent_calls ?? 10;
      const countries = l.allowed_countries ?? null;
      if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 60 || seconds > 14_400) details['limits.max_call_seconds'] = ['Must be from 60 to 14400.'];
      if (typeof concurrent !== 'number' || !Number.isInteger(concurrent) || concurrent < 1) details['limits.max_concurrent_calls'] = ['Must be at least 1.'];
      else if (concurrent > options.accountCallCap) details['limits.max_concurrent_calls'] = [`Must be at most ${options.accountCallCap}, the account's concurrent call cap.`];
      if (countries !== null && (!Array.isArray(countries) || countries.length === 0 || countries.some((c) => typeof c !== 'string' || !/^[A-Za-z]{2}$/.test(c)))) {
        details['limits.allowed_countries'] = ['Name at least one ISO 3166-1 alpha-2 code, or leave the field out.'];
      }
      limits = {
        max_call_seconds: Number(seconds),
        max_concurrent_calls: Number(concurrent),
        allowed_countries: countries === null ? null : [...new Set((countries as string[]).map((c) => c.toUpperCase()))],
      };
    }
    if (Object.keys(details).length > 0) return failure(400, 'VALIDATION_001', 'The agent is invalid', details);
    return { value: { name: name as string, sessionType, websocketUrl, greeting, tools, transferTargets, fallback, limits } };
  }

  async function route(req: IncomingMessage, url: URL, body: Record<string, unknown>): Promise<Reply> {
    const method = req.method ?? 'GET';
    const path = url.pathname;
    const parts = path.split('/').filter(Boolean).map((part) => decodeURIComponent(part));

    if (path.startsWith('/__mock/')) return control(method, parts, body);
    if (parts[0] !== 'v3') return failure(404, 'RESOURCE_001', 'Not found');
    if (!req.headers['x-api-key']) return failure(401, 'AUTH_001', 'Missing x-api-key header');

    const key = typeof req.headers['idempotency-key'] === 'string' ? `${method} ${path} ${req.headers['idempotency-key']} ${req.headers['x-profile-id'] ?? ''}` : null;
    if (key && idempotent.has(key)) return idempotent.get(key) as Reply;
    const reply = await v3(req, method, parts.slice(1), body);
    if (key && reply.status < 300) idempotent.set(key, reply);
    return reply;
  }

  async function v3(req: IncomingMessage, method: string, parts: string[], body: Record<string, unknown>): Promise<Reply> {
    const sandbox = body.sandbox === true;
    const [family, a, b, c] = parts;

    if (family === 'me' && method === 'GET') return ok({ id: MOCK_ORGANIZATION_ID, name: MOCK_ORGANIZATION_NAME, type: 'organization' });

    if (family === 'sender-profiles') {
      if (method === 'POST' && !a) {
        const name = str(body.name);
        const shortName = str(body.short_name);
        if (!name) return failure(400, 'VALIDATION_004', 'A required field is missing', { name: ['name is required'] });
        // Sent requires a short name: 3 to 11 characters of letters, digits and spaces, with at least one letter.
        if (!shortName) return failure(400, 'VALIDATION_004', 'A required field is missing', { short_name: ['short_name is required', 'short_name must be at least 3 characters'] });
        if (shortName.length < 3 || shortName.length > 11 || !/^(?=.*[A-Za-z])[A-Za-z0-9 ]+$/.test(shortName)) {
          return failure(400, 'VALIDATION_001', 'The profile is invalid', { short_name: ['3 to 11 characters of letters, numbers and spaces, with at least one letter.'] });
        }
        // A sandbox request answers 201 with an id and a placeholder key, and creates nothing: the id belongs to no profile.
        const id = `${sandbox ? 'sandbox_' : 'prof_'}${randomUUID()}`;
        if (!sandbox) profiles.set(id, { id, name, billing: rec(body.billing).inherit === true ? 'inherit' : 'own' });
        return ok({ id, name, short_name: shortName, api_key: sandbox ? 'sntdm_test_xxxxxxxxxxxx' : `sk_mock_${randomBytes(8).toString('hex')}`, created_at: new Date().toISOString() }, 201);
      }
      if (method === 'DELETE' && a) {
        if (!profiles.delete(a)) return failure(404, 'RESOURCE_014', 'Sender profile not found');
        for (const agent of [...agents.values()]) if (agent.profileId === a) agents.delete(agent.id);
        for (const n of [...numbers.values()]) if (n.profileId === a) numbers.delete(n.number);
        return { status: 204 };
      }
      return failure(404, 'RESOURCE_001', 'Not found');
    }

    if (family === 'webhooks') {
      if (method === 'GET' && !a) {
        return ok({ webhooks: [...webhooks.values()].map((w) => ({ id: w.id, display_name: 'Call events', endpoint_url: w.endpointUrl, event_types: w.eventTypes, is_inheritable: w.inheritable, is_active: w.active, webhook_version: 2 })), pagination: { has_more: false, page: 1 } });
      }
      if (method === 'POST' && !a) {
        const id = `wh_${randomBytes(4).toString('hex')}`;
        const secret = `whsec_${randomBytes(24).toString('base64')}`;
        const hook: Webhook = { id, endpointUrl: str(body.endpoint_url) ?? '', eventTypes: Array.isArray(body.event_types) ? (body.event_types as string[]) : [], inheritable: body.is_inheritable === true, active: true, secret };
        if (!sandbox) webhooks.set(id, hook);
        return ok({ id, endpoint_url: hook.endpointUrl, event_types: hook.eventTypes, is_inheritable: hook.inheritable, is_active: true, signing_secret: secret }, 201);
      }
      return failure(404, 'RESOURCE_001', 'Not found');
    }

    if (family === 'voice' && a === 'tokens' && method === 'POST') {
      const profile = profileOf(req);
      if (isReply(profile)) return profile;
      if (!profile) return failure(400, 'VALIDATION_001', 'The mock needs x-profile-id on voice requests');
      const identity = str(body.identity);
      if (!identity || !/^[A-Za-z0-9_-]{1,200}$/.test(identity)) return failure(400, 'VALIDATION_011', 'identity is missing or has characters outside letters, digits, - and _');
      const number = str(body.number);
      if (!number || numbers.get(number)?.profileId !== profile.id) return failure(400, 'BUSINESS_024', 'Phone number is not voice-enabled for this account');
      const ttl = body.ttl === undefined ? 600 : Number(body.ttl);
      if (!Number.isInteger(ttl) || ttl < 1 || ttl > 3600) return failure(400, 'VALIDATION_001', 'ttl must be 1 to 3600');
      return ok({ token: `vt_mock_${randomBytes(16).toString('hex')}`, identity, number, expires_at: new Date(options.now() + ttl * 1000).toISOString() }, sandbox ? 202 : 200);
    }
    if (family === 'voice' && a === 'agents') return agentRoute(req, method, b, c, body, sandbox);
    if (family === 'voice' && a === 'calls' && method === 'GET' && !b) {
      const profile = profileOf(req);
      if (isReply(profile)) return profile;
      callList.requests += 1;
      const number = url(req).searchParams.get('number');
      // A fault named for one number leaves every other number's reads alone, so tests of different tenants can run side by side.
      const fault = (number ? listFaults.get(number) : undefined) ?? callList;
      if (number) listReads.set(number, (listReads.get(number) ?? 0) + 1);
      if (fault.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, fault.delayMs));
      if (fault.fail) return failure(500, 'INTERNAL_001', 'The mock was told to fail this read.');
      const size = Math.min(100, Number(url(req).searchParams.get('page_size') ?? 20) || 20);
      const list = [...calls.values()].filter((call) => call.profileId === profile?.id && (!number || call.number === number) && !call.unlisted).sort((x, y) => y.startedAt.localeCompare(x.startedAt)).slice(0, size);
      return ok({ calls: list.map(callJson), pagination: { has_more: false, page: 1 } });
    }
    if (family === 'channels' && a === 'voice') return numberRoute(req, method, b, c, body, sandbox);
    return failure(404, 'RESOURCE_001', 'Not found');
  }

  const url = (req: IncomingMessage) => new URL(req.url ?? '/', `http://${HOST}`);

  function agentRoute(req: IncomingMessage, method: string, id: string | undefined, action: string | undefined, body: Record<string, unknown>, sandbox: boolean): Reply {
    const profile = profileOf(req);
    if (isReply(profile)) return profile;
    if (!profile) return failure(400, 'VALIDATION_001', 'The mock needs x-profile-id on voice requests');
    if (method === 'POST' && !id) {
      const checked = checkAgent(body);
      if (isReply(checked)) return checked;
      if ([...agents.values()].filter((existing) => existing.profileId === profile.id).length >= AGENT_CAP) return failure(409, 'BUSINESS_031', `This account may hold at most ${AGENT_CAP} voice agents.`);
      const agent: Agent = { id: `agent_${randomUUID()}`, profileId: profile.id, signingSecret: `whsec_${randomBytes(24).toString('base64')}`, createdAt: new Date().toISOString(), ...checked.value };
      if (!sandbox) agents.set(agent.id, agent);
      return ok(agentJson(agent, true), sandbox ? 202 : 201);
    }
    const agent = id ? agents.get(id) : undefined;
    // An agent that is not the caller's is 404, not 403.
    if (!agent || agent.profileId !== profile.id) return failure(404, 'RESOURCE_013', 'Voice agent not found');
    if (method === 'GET' && !action) return ok(agentJson(agent));
    if (method === 'PATCH' && !action) {
      const checked = checkAgent(body, agent);
      if (isReply(checked)) return checked;
      if (!sandbox) Object.assign(agent, checked.value);
      return ok(agentJson({ ...agent, ...checked.value }));
    }
    if (method === 'DELETE' && !action) {
      if ([...numbers.values()].some((n) => n.agentId === agent.id)) return failure(409, 'CONFLICT_014', 'A voice number of yours routes calls to this agent.');
      if (!sandbox) agents.delete(agent.id);
      return { status: 204 };
    }
    if (method === 'POST' && action === 'rotate-secret') {
      const secret = `whsec_${randomBytes(24).toString('base64')}`;
      if (!sandbox) agent.signingSecret = secret;
      return ok({ signing_secret: secret }, sandbox ? 202 : 200);
    }
    return failure(404, 'RESOURCE_001', 'Not found');
  }

  async function numberRoute(req: IncomingMessage, method: string, number: string | undefined, action: string | undefined, body: Record<string, unknown>, sandbox: boolean): Promise<Reply> {
    const profile = profileOf(req);
    if (isReply(profile)) return profile;
    if (!profile) return failure(400, 'VALIDATION_001', 'The mock needs x-profile-id on voice requests');
    if (method === 'POST' && !number) {
      const given = body.number;
      const areaCode = str(body.area_code);
      const callbackUrl = str(body.callback_url);
      const agentId = str(body.agent_id);
      if (given !== undefined && !str(given)) return failure(400, 'VALIDATION_001', 'The number is empty');
      if (given !== undefined && areaCode) return failure(400, 'VALIDATION_001', 'Send number or area_code, not both');
      if (!callbackUrl && !agentId) return failure(400, 'VALIDATION_001', 'Send callback_url or agent_id');
      if (callbackUrl && !/^https?:\/\/\S+$/.test(callbackUrl)) return failure(400, 'VALIDATION_001', 'callback_url must be an absolute http or https URL');
      if (agentId) {
        const agent = agents.get(agentId);
        if (!agent || agent.profileId !== profile.id) return failure(404, 'RESOURCE_013', 'Voice agent not found');
      }
      let value = str(given);
      if (value && !E164.test(value)) return failure(400, 'BUSINESS_022', 'Phone number is not owned by this account');
      if (value && numbers.get(value) && numbers.get(value)?.profileId !== profile.id) return failure(409, 'RESOURCE_007', 'Another account already carries calls on this number');
      if (!value && options.newNumbers === 'blocked') {
        return failure(403, 'BUSINESS_034', 'The account is not ready to run agents. Finish what details lists, then try again.', { billing_auto_charge: ['Turn on auto-charge, so the balance tops itself up while your agents run.'] });
      }
      if (!value) {
        if (areaCode && !/^\d{3}$/.test(areaCode)) return failure(409, 'BUSINESS_028', 'No phone number is available for the requested area');
        do {
          value = `+1${areaCode ?? '212'}5550${String(100 + (serial++ % 100)).padStart(3, '0')}`.slice(0, 12);
        } while (numbers.has(value));
      }
      const existing = numbers.get(value);
      const record: VoiceNumber = existing ?? { number: value, profileId: profile.id, status: 'ACTIVE', callbackUrl, agentId, settled: false, secret: `whsec_${randomBytes(24).toString('base64')}`, configId: randomUUID(), createdAt: new Date().toISOString() };
      if (existing) Object.assign(record, { callbackUrl: callbackUrl ?? existing.callbackUrl, agentId: agentId ?? existing.agentId, status: 'ACTIVE' });
      if (!sandbox) numbers.set(value, record);
      return ok({ ...numberJson(record), callback_secret: record.secret }, sandbox ? 202 : 201);
    }
    const record = number ? numbers.get(number) : undefined;
    if (method === 'GET' && !number) return ok([...numbers.values()].filter((n) => n.profileId === profile.id).map(numberJson));
    if (!record || record.profileId !== profile.id) return failure(404, 'RESOURCE_013', 'Voice number not found');
    if (method === 'GET' && !action) {
      // The provider applies a move to an agent on its own clock. The first read after it settles it.
      if (record.agentId) record.settled = true;
      return ok(numberJson(record));
    }
    if (method === 'PATCH' && !action) {
      if (!['status', 'agent_id', 'callback_url', 'default_for_app_calls'].some((k) => k in body)) return failure(400, 'VALIDATION_001', 'Name a field to change');
      if ('agent_id' in body && body.agent_id !== null) {
        const agent = agents.get(String(body.agent_id));
        if (!agent || agent.profileId !== profile.id) return failure(404, 'RESOURCE_013', 'Voice agent not found');
      }
      const next = { ...record };
      if ('agent_id' in body) {
        next.agentId = body.agent_id === null ? null : String(body.agent_id);
        next.settled = false;
      }
      if (typeof body.callback_url === 'string') next.callbackUrl = body.callback_url;
      if (typeof body.status === 'string') next.status = body.status.toUpperCase() === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
      if (!sandbox) Object.assign(record, next);
      return ok(numberJson(next));
    }
    if (method === 'POST' && action === 'rotate-secret') {
      const secret = `whsec_${randomBytes(24).toString('base64')}`;
      if (!sandbox) record.secret = secret;
      return ok({ callback_secret: secret }, sandbox ? 202 : 200);
    }
    if (method === 'POST' && action === 'test') {
      if (!record.callbackUrl) return ok({ outcome: 'http_error', call_id: `call_${randomUUID()}`, error: { reason: 'http_error', message: 'The number has no callback URL.' } });
      const question = { type: 'call.request', version: '1', callId: `call_${randomUUID()}`, number: record.number, timestamp: new Date().toISOString(), test: true, direction: 'outbound', from: { kind: 'user', identity: 'test-user' }, to: { kind: 'number', number: '+12025550142' } };
      const answer = await askCallback(record, question);
      return ok({ outcome: answer.outcome, call_id: question.callId, answer: answer.answer ?? null, error: answer.outcome === 'ok' ? null : { reason: answer.outcome, message: answer.message ?? 'The callback did not answer with a usable answer.' } });
    }
    return failure(404, 'RESOURCE_001', 'Not found');
  }

  const callJson = (call: Call) => ({
    id: call.id,
    direction: call.direction,
    status: call.status,
    mode: call.mode,
    agent_id: call.agentId,
    number: call.number,
    from: { kind: 'number', value: call.fromNumber },
    to: { kind: 'number', value: call.toNumber },
    failure_reason: call.failureReason,
    duration_seconds: call.durationSeconds,
    price: call.price,
    started_at: call.startedAt,
    ended_at: call.endedAt,
  });

  // One attempt at the callback, with the deadline Sent uses, and one retry unless the first answer was a 4xx.
  async function askCallback(record: VoiceNumber, question: Record<string, unknown>): Promise<{ outcome: string; answer?: Record<string, unknown>; status?: number; message?: string }> {
    let last: { outcome: string; answer?: Record<string, unknown>; status?: number; message?: string } = { outcome: 'connection_failed' };
    for (const attempt of [0, 1]) {
      const raw = JSON.stringify(question);
      const timestamp = String(Math.floor(options.now() / 1000));
      try {
        const response = await fetch(record.callbackUrl as string, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'user-agent': 'SentDM-Voice/1.0',
            'x-webhook-id': record.configId,
            'x-webhook-timestamp': timestamp,
            'x-webhook-signature': signPayload(raw, record.configId, timestamp, record.secret),
            'x-request-id': `req_${randomBytes(5).toString('hex')}`,
            ...(attempt === 1 && { 'x-sent-retry': '1' }),
          },
          body: raw,
          redirect: 'manual',
          signal: AbortSignal.timeout(CALLBACK_DEADLINE_MS),
        });
        const text = await response.text();
        if (response.status >= 400 && response.status < 500) return { outcome: 'http_error', status: response.status, message: `The callback answered ${response.status}.` };
        if (response.status >= 200 && response.status < 300) {
          let parsed: Record<string, unknown> | undefined;
          try {
            parsed = JSON.parse(text) as Record<string, unknown>;
          } catch {
            parsed = undefined;
          }
          const action = rec(parsed?.action).action;
          if (typeof action === 'string' && ['connectToUser', 'connectToNumber', 'connectToConference', 'playMenu', 'park', 'hangup', 'reject'].includes(action)) return { outcome: 'ok', answer: parsed, status: response.status };
          last = { outcome: 'invalid_answer', status: response.status, message: 'The answer has no known action.' };
        } else last = { outcome: 'http_error', status: response.status, message: `The callback answered ${response.status}.` };
      } catch (err) {
        last = { outcome: err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'connection_failed', message: err instanceof Error ? err.message : String(err) };
      }
    }
    return last;
  }

  async function deliver(event: string, call: Call, extra: Record<string, unknown> = {}, duplicate = false): Promise<void> {
    const hook = [...webhooks.values()].find((w) => w.active && w.inheritable && w.eventTypes.includes('call'));
    if (!hook) return;
    // A call that was backdated started in the past, and Sent's first event says so.
    const at = new Date(event === 'call.initiated' ? Date.parse(call.startedAt) : options.now()).toISOString();
    const raw = JSON.stringify({
      field: 'call',
      event,
      timestamp: at,
      payload: { account_id: call.profileId, call_id: call.id, channel: 'voice', number: call.number, mode: call.mode, ...(call.agentId && { agent_id: call.agentId }), updated_at: at, ...extra },
    });
    const id = `msg_${randomUUID()}`;
    const send = async () => {
      // Sent retries a delivery that did not get a 2xx. The mock tries three times, a short while apart.
      for (let attempt = 0; attempt < 3; attempt++) {
        const timestamp = String(Math.floor(options.now() / 1000));
        try {
          const response = await fetch(hook.endpointUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': signPayload(raw, id, timestamp, hook.secret) },
            body: raw,
            signal: AbortSignal.timeout(10_000),
          });
          if (response.ok) return;
          options.log(`webhook ${event} answered ${response.status}`);
        } catch (err) {
          options.log(`webhook ${event} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        await sleep(300);
      }
    };
    await send();
    // The same delivery again, with the same webhook-id: what a retry looks like to the receiver.
    if (duplicate) await send();
  }

  const callList = { fail: false, delayMs: 0, requests: 0 };
  const listFaults = new Map<string, { fail: boolean; delayMs: number }>();
  const listReads = new Map<string, number>();
  const live = (predicate: (call: Call) => boolean) => [...calls.values()].filter((call) => (call.status === 'INITIATED' || call.status === 'ANSWERED') && predicate(call)).length;

  const finish = async (call: Call, status: 'COMPLETED' | 'FAILED', reason: string | null, duplicate: boolean, silent = false) => {
    call.status = status;
    call.endedAt = new Date(options.now()).toISOString();
    call.failureReason = reason;
    if (status === 'COMPLETED') {
      call.durationSeconds = Math.max(1, Math.round((options.now() - Date.parse(call.startedAt)) / 1000));
      call.price = Math.round(Math.ceil(call.durationSeconds / 60) * PRICE_PER_MINUTE * 1e6) / 1e6;
      if (silent) return;
      await deliver('call.completed', call, { duration_seconds: call.durationSeconds, price: call.price }, duplicate);
    } else if (!silent) await deliver('call.failed', call, reason ? { reason } : {}, duplicate);
  };

  // Places a simulated call. Resolves once the call is decided and answered or turned away. The rest of the call goes on in the background.
  async function placeCall(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const number = str(body.number) ?? '';
    const record = numbers.get(number);
    if (!record) return { error: `No voice number ${number}` };
    const direction = body.direction === 'outbound' ? 'outbound' : 'inbound';
    const peer = str(body.peer);
    const durationMs = typeof body.durationMs === 'number' ? Math.max(0, body.durationMs) : 3000;
    // backdateSeconds: the call started this long ago, so a test can try what the app does with an old call without waiting for it to age.
    const backdateMs = typeof body.backdateSeconds === 'number' ? Math.max(0, body.backdateSeconds) * 1000 : 0;
    const duplicate = body.duplicate === true;
    // stuck: the call is admitted and never answered or ended, as a browser call whose windows were closed. Sent's record stays INITIATED.
    // loseEnd: the call ends at Sent, and its end webhook never arrives. unlisted: GET /v3/voice/calls leaves the call out.
    const stuck = body.stuck === true;
    // noAnswerSignal: the call connects and is held open, but Sent's record stays INITIATED and no call.answered is sent, which is how a
    // call between two browser lines of an agent tenant was seen on 2026-12-20 (answered_at null, COMPLETED when it ended).
    const noAnswerSignal = body.noAnswerSignal === true;
    const loseEnd = body.loseEnd === true;
    const agent = record.agentId ? agents.get(record.agentId) : undefined;
    const call: Call = {
      id: `call_${randomUUID()}`,
      profileId: record.profileId,
      number,
      direction,
      mode: agent ? 'agent' : 'inapp',
      agentId: agent?.id ?? null,
      fromNumber: direction === 'inbound' ? peer : null,
      toNumber: direction === 'inbound' ? number : peer,
      status: 'INITIATED',
      failureReason: null,
      startedAt: new Date(options.now() - backdateMs).toISOString(),
      endedAt: null,
      durationSeconds: null,
      price: null,
      unlisted: body.unlisted === true,
    };
    calls.set(call.id, call);
    // Sent sends call.initiated before its own checks run.
    await deliver('call.initiated', call, {}, duplicate);

    const reply = (outcome: string, extra: Record<string, unknown> = {}) => ({ callId: call.id, mode: call.mode, outcome, peerCountry: peer ? countryOf(peer) : null, ...extra });

    if (record.status === 'INACTIVE') {
      await finish(call, 'FAILED', 'rejected', duplicate);
      return reply('number_off');
    }
    if (live((other) => other.id !== call.id) >= options.accountCallCap) {
      await finish(call, 'FAILED', 'concurrent_call_limit', duplicate);
      return reply('account_cap');
    }

    const connect = async () => {
      if (stuck) return;
      if (!noAnswerSignal) {
        call.status = 'ANSWERED';
        await deliver('call.answered', call, {}, duplicate);
        if (agent) await deliver('call.agent_connected', call, {}, duplicate);
      }
      const timer = setTimeout(() => {
        timers.delete(timer);
        void finish(call, 'COMPLETED', null, duplicate, loseEnd);
      }, durationMs);
      timers.add(timer);
    };

    if (agent) {
      if (live((other) => other.agentId === agent.id && other.id !== call.id) >= agent.limits.max_concurrent_calls) {
        await finish(call, 'FAILED', 'agent_busy', duplicate);
        return reply('agent_busy');
      }
      await connect();
      return reply('agent');
    }

    if (!record.callbackUrl) {
      await finish(call, 'FAILED', 'callback_not_configured', duplicate);
      return reply('callback_not_configured');
    }
    const question = {
      type: 'call.request',
      version: '1',
      callId: call.id,
      number,
      timestamp: new Date(options.now()).toISOString(),
      direction,
      from: direction === 'inbound' ? (peer ? { kind: 'number', number: peer } : { kind: 'anonymous' }) : { kind: 'user', identity: str(body.user) ?? 'desk-1' },
      to: direction === 'inbound' ? { kind: 'number', number } : { kind: 'number', number: peer },
    };
    const answer = await askCallback(record, question);
    if (answer.outcome !== 'ok') {
      await finish(call, 'FAILED', answer.status !== undefined && answer.status >= 400 && answer.status < 500 ? 'rejected' : answer.outcome === 'invalid_answer' ? 'invalid_answer' : 'callback_timeout', duplicate);
      return reply('callback_failed', { status: answer.status ?? null });
    }
    const act = rec(answer.answer?.action);
    const action = String(act.action);
    if (action === 'reject') {
      await finish(call, 'FAILED', 'rejected', duplicate);
      return reply('rejected', { reason: str(act.reason) ?? 'declined' });
    }
    if (action === 'hangup') {
      await connect();
      return reply('hangup');
    }
    await connect();
    return reply('connected', { action });
  }

  async function control(method: string, parts: string[], body: Record<string, unknown>): Promise<Reply> {
    const [, name] = parts;
    if (method === 'POST' && name === 'calls') return { status: 200, body: await placeCall(body) };
    if (method === 'POST' && name === 'call-list') {
      // Makes the reads of GET /v3/voice/calls fail or answer late, for the number named or, with no number, for every number.
      const setting = { fail: body.fail === true, delayMs: typeof body.delayMs === 'number' ? Math.max(0, body.delayMs) : 0 };
      const target = str(body.number);
      if (target) {
        if (setting.fail || setting.delayMs > 0) listFaults.set(target, setting);
        else listFaults.delete(target);
      } else Object.assign(callList, setting);
      return { status: 200, body: { ok: true, number: target, ...setting } };
    }
    if (method === 'POST' && name === 'webhook') {
      // Where the webhooks go, for a mock started before the app knew its address.
      const target = str(body.url);
      const secret = str(body.secret);
      if (target && secret) {
        appBase = target;
        webhooks.set('wh_mock', { id: 'wh_mock', endpointUrl: target, eventTypes: ['call'], inheritable: true, active: true, secret });
      }
      return { status: 200, body: { ok: true, url: appBase } };
    }
    if (method === 'GET' && name === 'state') {
      return {
        status: 200,
        body: {
          profiles: profiles.size,
          agents: [...agents.values()].map((a) => ({ id: a.id, name: a.name, profileId: a.profileId, limits: a.limits })),
          numbers: [...numbers.values()].map((n) => ({ number: n.number, profileId: n.profileId, status: n.status, routesTo: routesTo(n), agentId: n.agentId })),
          calls: calls.size,
          listReads: Object.fromEntries(listReads),
          live: live(() => true),
        },
      };
    }
    return { status: 404, body: { error: 'Unknown control route.' } };
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        const reply = await route(req, url(req), req.method === 'GET' || req.method === 'DELETE' ? {} : await readBody(req));
        res.writeHead(reply.status, { 'content-type': 'application/json', 'x-sandbox': 'false' });
        res.end(reply.status === 204 ? undefined : JSON.stringify(reply.body ?? {}));
      } catch (err) {
        options.log(err instanceof Error ? (err.stack ?? err.message) : String(err));
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify(failure(500, 'SERVER_001', 'The mock failed.').body));
      }
    })();
  });

  return {
    server,
    port: options.port,
    url: `http://${HOST}:${options.port}`,
    state: { profiles, agents, numbers, calls, webhooks },
    callList,
    close: () =>
      new Promise((resolve) => {
        for (const timer of timers) clearTimeout(timer);
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export async function startMock(partial: Partial<MockOptions> = {}): Promise<MockSent> {
  const mock = createMock(partial);
  await new Promise<void>((resolve, reject) => {
    mock.server.once('error', reject);
    mock.server.listen(partial.port ?? DEFAULT_PORT, HOST, resolve);
  });
  const port = (mock.server.address() as AddressInfo).port;
  return { ...mock, port, url: `http://${HOST}:${port}` };
}

const USAGE = `Usage:
  npm run mock:sent

A local stand in for the Sent API and the voice gateway. Nothing is placed or delivered.

Settings, as environment variables:
  MOCK_SENT_PORT         Port to listen on, default ${DEFAULT_PORT}. The mock listens on 127.0.0.1 only.
  MOCK_WEBHOOK_URL       Where call webhooks are posted, for example http://127.0.0.1:3000/webhooks/sent
  SENT_DM_WEBHOOK_SECRET Secret that signs the webhooks. Use the same value in the app.
  MOCK_ACCOUNT_CALL_CAP  Concurrent call cap of the mock account, default ${DEFAULT_ACCOUNT_CALL_CAP}.
  MOCK_NEW_NUMBERS       Set to "blocked" to refuse requests for a new number with 403 BUSINESS_034. Default: available.

Control routes, no key needed:
  POST /__mock/calls     {"number":"+12125550101","peer":"+12125550142","direction":"inbound","durationMs":3000,"duplicate":false}
                         places a simulated call and answers how it was decided. Add "stuck":true for a call that is
                         never answered and never ends, "loseEnd":true for a call whose end webhook is never sent, and
                         "unlisted":true for a call that GET /v3/voice/calls leaves out, and
                         "noAnswerSignal":true for a call that is held open with no answered event and an INITIATED record, and
                         "backdateSeconds":90 for a call that started that long ago
  POST /__mock/call-list {"number":"+12125550101","fail":false,"delayMs":1500}
                         makes the reads of the call list for that number fail or answer late. Without a number it applies to all.
                         Send it with no fail and no delay to put the number back to normal.
  POST /__mock/webhook   {"url":"http://127.0.0.1:3000/webhooks/sent","secret":"whsec_..."}
  GET  /__mock/state     what the mock holds`;

export async function start(argv: string[], env: Record<string, string | undefined>, log: (line: string) => void = console.log): Promise<{ code: number; mock?: MockSent }> {
  if (argv.includes('--help') || argv.includes('-h')) {
    log(USAGE);
    return { code: 0 };
  }
  const unknown = argv.filter((arg) => !['--help', '-h'].includes(arg));
  if (unknown.length > 0) {
    log(`Unknown option: ${unknown.join(' ')}\n\n${USAGE}`);
    return { code: 1 };
  }
  const port = Number(env.MOCK_SENT_PORT ?? DEFAULT_PORT);
  const cap = Number(env.MOCK_ACCOUNT_CALL_CAP ?? DEFAULT_ACCOUNT_CALL_CAP);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    log('MOCK_SENT_PORT must be a whole number between 0 and 65535.');
    return { code: 1 };
  }
  if (!Number.isInteger(cap) || cap < 1) {
    log('MOCK_ACCOUNT_CALL_CAP must be a whole number of at least 1.');
    return { code: 1 };
  }
  const mock = await startMock({ port, webhookUrl: env.MOCK_WEBHOOK_URL ?? '', webhookSecret: env.SENT_DM_WEBHOOK_SECRET ?? '', accountCallCap: cap, newNumbers: env.MOCK_NEW_NUMBERS === 'blocked' ? 'blocked' : 'available', log });
  log(`Mock Sent listening on ${mock.url}. Nothing is placed or delivered.`);
  return { code: 0, mock };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await start(process.argv.slice(2), process.env);
  if (result.code !== 0 || !result.mock) process.exit(result.code);
  const stop = async () => {
    await result.mock?.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
