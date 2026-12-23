import { randomUUID } from 'node:crypto';
import type { CallbackTest, CreateTenantResult, LimitsView, TenantDetail } from '../lib/client/types';
import { isVoiceLine, voiceIdentity } from '../lib/client/voice';
import { limitsOf } from './callback';
import { callbackUrlFor, type Config, MAX_CALL_SECONDS, MIN_CALL_SECONDS } from './config';
import { isE164, normalizeCountries } from './countries';
import { ApiError, errorMessage, explainSentError } from './errors';
import { LIST_LAG_SECONDS, settleFromSent } from './live-sync';
import { staleAfterSeconds, type TenantLimits } from './policy';
import { type SecretBox, secretContext } from './secrets';
import type { ProfileApi, Sent, VoiceAgentSpec, VoiceToken } from './sent';
import { DuplicateError, type SentCallRecord, type Store, type TenantPatch, type TenantRow } from './store';
import { buildDetail, statusOf } from './views';

// The tenant lifecycle: create, retry, change limits, suspend, delete. Every Sent request here goes through a ProfileApi, which
// carries the tenant's sender profile id, or through OrganizationApi for the profile itself.

export interface TenantsDeps {
  store: Store;
  sent: Sent;
  config: Config;
  secretBox: SecretBox;
  now: () => number;
  random?: (() => string) | undefined;
}

const NAME = { min: 2, max: 40 };
const GREETING_MAX = 4096;
const WSS_MAX = 2048;
export const RECENT_CALLS = 25;
const RECONCILE_CALLS = 200;

export const LIMIT_KEYS = ['maxConcurrentCalls', 'allowedCountries', 'maxCallSeconds'] as const;
export const SETTING_KEYS = ['greeting', 'forwardNumber'] as const;
export const hasAny = (body: Record<string, unknown>, keys: readonly string[]) => keys.some((key) => key in body);

const bad = (message: string, code = 'invalid') => new ApiError(400, message, { code });

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);

export function parseLimits(input: Record<string, unknown>, config: Pick<Config, 'accountCallCap'>, current: TenantLimits): TenantLimits {
  const next = { ...current };
  if (input.maxConcurrentCalls !== undefined) {
    const value = input.maxConcurrentCalls;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > config.accountCallCap) {
      throw bad(`Max concurrent calls must be a whole number from 1 to ${config.accountCallCap}, the concurrent call cap of the Sent account.`, 'invalid_max_concurrent_calls');
    }
    next.maxConcurrentCalls = value;
  }
  if (input.maxCallSeconds !== undefined) {
    const value = input.maxCallSeconds;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < MIN_CALL_SECONDS || value > MAX_CALL_SECONDS) {
      throw bad(`Max call length must be a whole number of seconds from ${MIN_CALL_SECONDS} to ${MAX_CALL_SECONDS}.`, 'invalid_max_call_seconds');
    }
    next.maxCallSeconds = value;
  }
  if (input.allowedCountries !== undefined) {
    const parsed = normalizeCountries(Array.isArray(input.allowedCountries) && input.allowedCountries.length === 0 ? undefined : input.allowedCountries);
    if (!parsed.ok) throw bad(parsed.error, 'invalid_allowed_countries');
    next.allowedCountries = parsed.value;
  }
  return next;
}

function parseWebsocketUrl(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw bad('The agent address must be a wss:// URL such as wss://agent.example.com/calls.', 'invalid_websocket_url');
  }
  if (url.protocol !== 'wss:' || url.username || url.password || raw.length > WSS_MAX) {
    throw bad('The agent address must be a wss:// URL without credentials, at most 2,048 characters.', 'invalid_websocket_url');
  }
  return raw;
}

function parseNumber(value: unknown, field: string): string | null {
  const raw = text(value);
  if (!raw) return null;
  if (!isE164(raw)) throw bad(`${field} must be a phone number in E.164 format, such as +12125550100.`, 'invalid_number');
  return raw;
}

function parseSettings(tenant: TenantRow, input: Record<string, unknown>): { change: Partial<VoiceAgentSpec>; patch: TenantPatch } {
  const change: Partial<VoiceAgentSpec> = {};
  const patch: TenantPatch = {};
  if (input.greeting !== undefined) {
    const greeting = text(input.greeting) ?? null;
    if (greeting && greeting.length > GREETING_MAX) throw bad(`The greeting can have at most ${GREETING_MAX} characters.`, 'invalid_greeting');
    change.greeting = patch.greeting = greeting;
  }
  if (input.forwardNumber !== undefined) {
    const forwardNumber = parseNumber(input.forwardNumber, 'The desk number');
    if (tenant.routing === 'callback' && !forwardNumber) throw bad('Calls answered by this app need a desk number to ring.', 'forward_number_required');
    change.forwardNumber = patch.forwardNumber = forwardNumber;
  }
  if (Object.keys(patch).length === 0) throw bad('Send a greeting or a desk number to change.', 'nothing_to_change');
  return { change, patch };
}

const sentFailure = (err: unknown): ApiError => {
  if (err instanceof ApiError) return err;
  const explained = explainSentError(err);
  if (explained) return new ApiError(explained.status, explained.message, { code: explained.code ?? 'sent_error', ...(explained.fix && { fix: explained.fix }), ...(explained.requestId && { extra: { requestId: explained.requestId } }) });
  return new ApiError(502, `Sent could not be reached or answered with something unexpected: ${errorMessage(err)}`, { code: 'sent_error' });
};

export function createTenants(deps: TenantsDeps) {
  const { store, sent, config, secretBox, now } = deps;
  const id = deps.random ?? randomUUID;
  const date = () => new Date(now());

  const specOf = (tenant: TenantRow): VoiceAgentSpec => ({
    name: tenant.name,
    greeting: tenant.greeting,
    websocketUrl: tenant.websocketUrl,
    forwardNumber: tenant.forwardNumber,
    limits: limitsOf(tenant),
  });

  async function require_(tenantId: string): Promise<TenantRow> {
    const tenant = await store.getTenant(tenantId);
    if (!tenant) throw new ApiError(404, 'Tenant not found.');
    return tenant;
  }

  const profileOf = (tenant: TenantRow): ProfileApi => {
    if (!tenant.profileId) throw new ApiError(409, 'This tenant has no Sent sender profile yet. Retry its setup first.', { code: 'no_profile' });
    return sent.forProfile(tenant.profileId);
  };

  async function detail(tenant: TenantRow): Promise<TenantDetail> {
    const [calls, usage, live] = await Promise.all([
      store.listCalls(tenant.id, { limit: RECENT_CALLS }),
      store.usage(tenant.id, new Date(now() - 30 * 24 * 60 * 60_000)),
      store.countLive(tenant.id, date(), staleAfterSeconds(tenant)),
    ]);
    return buildDetail(tenant, { calls, usage, live, config, now: now() });
  }

  // Runs the steps that are still missing. Each step saves what it got before the next one starts, so a retry continues where
  // the last attempt stopped, and every Sent request carries an idempotency key that belongs to the tenant and the step.
  async function provision(tenant: TenantRow): Promise<{ tenant: TenantRow; agentSigningSecret: string | null }> {
    let current = tenant;
    let agentSigningSecret: string | null = null;
    const save = async (patch: TenantPatch) => {
      current = (await store.updateTenant(current.id, patch, date())) ?? current;
    };
    try {
      if (!config.publicBaseUrl) {
        throw new ApiError(409, 'PUBLIC_BASE_URL is not set, so Sent has no address to post call questions to.', {
          code: 'public_url_missing',
          fix: 'Set PUBLIC_BASE_URL to the public https address of this app and restart it. Platform setup shows the exact steps.',
        });
      }
      await save({ status: 'provisioning', failureReason: null, createAttempts: current.createAttempts + 1 });

      if (!current.profileId) {
        const created = await sent.organization.createProfile({ name: current.name, billing: current.billing, idempotencyKey: `${current.id}-profile` });
        await save({ profileId: created.profileId });
      }
      const profile = sent.forProfile(current.profileId as string);

      if (current.routing === 'agent' && !current.agentId) {
        const agent = await profile.createAgent(specOf(current), `${current.id}-agent`);
        if (current.websocketUrl) agentSigningSecret = agent.signingSecret;
        await save({ agentId: agent.id, limitsSyncedAt: date().toISOString(), limitsError: null });
      }

      if (!current.callbackSecret) {
        const added = await profile.addVoiceNumber({
          number: current.number,
          areaCode: current.areaCode,
          callbackUrl: callbackUrlFor(config.publicBaseUrl),
          agentId: current.routing === 'agent' ? current.agentId : null,
          idempotencyKey: `${current.id}-number`,
        });
        await save({
          number: added.number,
          numberStatus: added.status,
          routesTo: added.routesTo,
          callbackSecret: secretBox.seal(added.callbackSecret, secretContext({ id: current.id, number: added.number })),
        });
      }
      await save({ status: statusOf(current, config).status, failureReason: null });
      return { tenant: current, agentSigningSecret };
    } catch (err) {
      const failure = sentFailure(err instanceof DuplicateError ? new ApiError(409, 'Another tenant already uses this number.', { code: 'number_taken' }) : err);
      const failed = (await store.updateTenant(current.id, { status: 'failed', failureReason: failure.message }, date())) ?? current;
      throw new ApiError(failure.status, failure.message, { ...failure.details, extra: { ...failure.details.extra, tenant: await detail(failed) } });
    }
  }

  async function create(input: Record<string, unknown>): Promise<CreateTenantResult> {
    const name = text(input.name);
    if (!name || name.length < NAME.min || name.length > NAME.max) throw bad(`Use ${NAME.min} to ${NAME.max} characters for the tenant name.`, 'invalid_name');
    const routing = input.routing === 'callback' ? 'callback' : input.routing === 'agent' ? 'agent' : null;
    if (!routing) throw bad('Choose how calls are answered: routing must be "agent" or "callback".', 'invalid_routing');
    const billing = input.billing === 'tenant' ? 'tenant' : input.billing === undefined || input.billing === 'organization' ? 'organization' : null;
    if (!billing) throw bad('Billing must be "organization" or "tenant".', 'invalid_billing');
    const greeting = text(input.greeting) ?? null;
    if (greeting && greeting.length > GREETING_MAX) throw bad(`The greeting can have at most ${GREETING_MAX} characters.`, 'invalid_greeting');
    const websocketUrl = parseWebsocketUrl(input.websocketUrl);
    if (websocketUrl && routing !== 'agent') throw bad('An agent address only applies when calls are answered by an agent.', 'invalid_websocket_url');
    const forwardNumber = parseNumber(input.forwardNumber, 'The desk number');
    if (routing === 'callback' && !forwardNumber) throw bad('Calls answered by this app need a desk number to ring, in E.164 format.', 'forward_number_required');
    const number = parseNumber(input.number, 'The tenant number');
    const areaCode = text(input.areaCode) ?? null;
    if (areaCode && number) throw bad('Give either a number the tenant holds or an area code for a new one, not both.', 'number_and_area_code');
    if (areaCode && !/^\d{3}$/.test(areaCode)) throw bad('The area code is three digits, such as 212. New numbers are US numbers.', 'invalid_area_code');
    const limits = parseLimits(input, config, {
      maxConcurrentCalls: config.defaultMaxConcurrentCalls,
      allowedCountries: config.defaultAllowedCountries,
      maxCallSeconds: config.defaultMaxCallSeconds,
    });
    if (number && (await store.getTenantByNumber(number))) throw new ApiError(409, 'Another tenant already uses this number.', { code: 'number_taken' });

    let tenant: TenantRow;
    try {
      tenant = await store.insertTenant(
        { id: id(), name, billing, routing, greeting: greeting ?? `Thanks for calling ${name}. How can I help?`, websocketUrl, forwardNumber, number, areaCode, ...limits },
        date(),
      );
    } catch (err) {
      if (err instanceof DuplicateError) throw new ApiError(409, err.field === 'number' ? 'Another tenant already uses this number.' : 'A tenant with this name already exists.', { code: err.field === 'number' ? 'number_taken' : 'name_taken' });
      throw err;
    }
    const { tenant: done, agentSigningSecret } = await provision(tenant);
    return { tenant: await detail(done), agentSigningSecret };
  }

  async function retry(tenantId: string): Promise<CreateTenantResult> {
    const tenant = await require_(tenantId);
    if (tenant.status !== 'failed') throw new ApiError(409, 'Only a tenant whose setup failed can be retried.', { code: 'not_failed' });
    const { tenant: done, agentSigningSecret } = await provision(tenant);
    return { tenant: await detail(done), agentSigningSecret };
  }

  // Sent holds the limits on the agent, so the agent is changed first. When Sent refuses, nothing changes here, and the console
  // never shows limits that Sent does not hold.
  async function updateLimits(tenantId: string, input: Record<string, unknown>): Promise<TenantDetail> {
    const tenant = await require_(tenantId);
    const limits = parseLimits(input, config, limitsOf(tenant));
    const patch: TenantPatch = { ...limits };
    if (tenant.agentId && tenant.profileId) {
      try {
        await profileOf(tenant).updateAgent(tenant.agentId, { limits });
      } catch (err) {
        throw sentFailure(err);
      }
      patch.limitsSyncedAt = date().toISOString();
      patch.limitsError = null;
    }
    const updated = await store.updateTenant(tenant.id, patch, date());
    return detail(updated ?? tenant);
  }

  // The desk and the greeting live on the agent too, and the desk is the fallback and the only transfer target.
  async function updateSettings(tenantId: string, input: Record<string, unknown>): Promise<TenantDetail> {
    const tenant = await require_(tenantId);
    const { change, patch } = parseSettings(tenant, input);
    if (tenant.agentId && tenant.profileId) {
      try {
        await profileOf(tenant).updateAgent(tenant.agentId, change);
      } catch (err) {
        throw sentFailure(err);
      }
    }
    return detail((await store.updateTenant(tenant.id, patch, date())) ?? tenant);
  }

  // Both parts are checked before either is written, so a refused body changes nothing here or at Sent.
  async function update(tenantId: string, input: Record<string, unknown>): Promise<TenantDetail> {
    const tenant = await require_(tenantId);
    const limits = hasAny(input, LIMIT_KEYS);
    const settings = hasAny(input, SETTING_KEYS);
    if (limits) parseLimits(input, config, limitsOf(tenant));
    if (settings) parseSettings(tenant, input);
    if (!settings) return updateLimits(tenantId, input);
    if (limits) await updateLimits(tenantId, input);
    return updateSettings(tenantId, input);
  }

  // Suspending takes effect here first, so this app turns calls away at once. Then Sent turns the number off, which also stops
  // calls that would reach the agent. When Sent fails, the tenant stays suspended here and the error says Sent still routes calls.
  async function setSuspended(tenantId: string, suspended: boolean): Promise<TenantDetail> {
    const tenant = await require_(tenantId);
    if (suspended) await store.updateTenant(tenant.id, { suspended: true }, date());
    if (tenant.number && tenant.profileId) {
      try {
        const number = await profileOf(tenant).setVoiceNumber(tenant.number, { status: suspended ? 'INACTIVE' : 'ACTIVE' });
        await store.updateTenant(tenant.id, { numberStatus: number.status, routesTo: number.routesTo }, date());
      } catch (err) {
        const failure = sentFailure(err);
        throw new ApiError(failure.status, suspended ? `The tenant is suspended here, but Sent did not turn its number off: ${failure.message}` : failure.message, {
          ...failure.details,
          fix: suspended ? 'Calls to an agent keep arriving until Sent turns the number off. Suspend again to retry.' : failure.details.fix,
        });
      }
    }
    if (!suspended) await store.updateTenant(tenant.id, { suspended: false }, date());
    return detail((await store.getTenant(tenant.id)) ?? tenant);
  }

  // Reads the number and the agent from Sent again. It refreshes the number status and where calls go, and it notices when Sent
  // holds other limits than the console, for example after an edit in the Sent dashboard.
  async function refresh(tenantId: string): Promise<TenantDetail> {
    const tenant = await require_(tenantId);
    if (!tenant.profileId) return detail(tenant);
    const profile = profileOf(tenant);
    const patch: TenantPatch = {};
    try {
      if (tenant.number) {
        const number = await profile.getVoiceNumber(tenant.number);
        if (number) Object.assign(patch, { numberStatus: number.status, routesTo: number.routesTo });
      }
      if (tenant.agentId) {
        const agent = await profile.getAgent(tenant.agentId);
        if (!agent) patch.limitsError = 'Sent has no agent with this id any more.';
        else if (!sameLimits(agent.limits, limitsOf(tenant))) patch.limitsError = 'Sent holds different limits than this console. Push them again to fix it.';
        else Object.assign(patch, { limitsError: null, limitsSyncedAt: date().toISOString() });
      }
    } catch (err) {
      throw sentFailure(err);
    }
    const updated = await store.updateTenant(tenant.id, patch, date());
    const next = updated ?? tenant;
    await store.updateTenant(next.id, { status: statusOf(next, config).status }, date());
    return detail((await store.getTenant(next.id)) ?? next);
  }

  // A call counts as live until it has been reported ended or has gone stale. Reading the tenant's calls from Sent settles the ones Sent
  // reports as ended, and closes the ones a list that reaches back to them no longer holds. A call Sent still lists as live is left
  // alone, because it may be live. The callback does the same read by itself when a question would reach the limit.
  async function reconcile(tenantId: string): Promise<{ tenant: TenantDetail; updated: number }> {
    const tenant = await require_(tenantId);
    if (!tenant.number) throw new ApiError(409, 'This tenant has no number yet.', { code: 'no_number' });
    let records: SentCallRecord[];
    try {
      records = await profileOf(tenant).listCalls({ number: tenant.number, limit: RECONCILE_CALLS });
    } catch (err) {
      throw sentFailure(err);
    }
    const updated = await settleFromSent(store, tenant, records, { limit: RECONCILE_CALLS, fetchedAt: date(), now: date(), lagSeconds: LIST_LAG_SECONDS });
    return { tenant: await detail(tenant), updated };
  }

  // The previous secret stops signing the moment Sent answers, so questions fail with 401 until the new one is stored.
  async function rotateCallbackSecret(tenantId: string): Promise<TenantDetail> {
    const tenant = await require_(tenantId);
    if (!tenant.number) throw new ApiError(409, 'This tenant has no number yet.', { code: 'no_number' });
    let secret: string;
    try {
      secret = await profileOf(tenant).rotateCallbackSecret(tenant.number);
    } catch (err) {
      throw sentFailure(err);
    }
    await store.updateTenant(tenant.id, { callbackSecret: secretBox.seal(secret, secretContext(tenant)) }, date());
    return detail((await store.getTenant(tenant.id)) ?? tenant);
  }

  async function testCallback(tenantId: string): Promise<CallbackTest> {
    const tenant = await require_(tenantId);
    if (!tenant.number) throw new ApiError(409, 'This tenant has no number yet.', { code: 'no_number' });
    // Observed live: Sent answers BUSINESS_023 ("Phone calls are not enabled for this account") for the test of a number it has turned off.
    if (tenant.suspended) throw new ApiError(409, 'This tenant is suspended, so its number is turned off at Sent and Sent will not test it. Resume it first.', { code: 'suspended' });
    try {
      return await profileOf(tenant).testCallback(tenant.number);
    } catch (err) {
      throw sentFailure(err);
    }
  }

  // The token lifetime. The browser SDK asks for a new one at 80% of it, so a short life costs only a few requests.
  const VOICE_TOKEN_SECONDS = 300;

  // Mints a token for one browser line of the tenant. The identity is made from the tenant id and the line, and is bound to the
  // tenant's own number, so every call the line places is asked about on this tenant's callback and counts against its limits.
  async function voiceToken(tenantId: string, input: Record<string, unknown>): Promise<VoiceToken> {
    const line = input.line === undefined ? 'a' : input.line;
    if (!isVoiceLine(line)) throw bad('The line is one of a, b, c or d.', 'invalid_line');
    const tenant = await require_(tenantId);
    if (!tenant.number) throw new ApiError(409, 'This tenant has no number yet.', { code: 'no_number' });
    if (tenant.suspended) throw new ApiError(409, 'This tenant is suspended, so its number is off. Resume it first.', { code: 'suspended' });
    try {
      return await profileOf(tenant).mintVoiceToken({ identity: voiceIdentity(tenant.id, line), number: tenant.number, ttlSeconds: VOICE_TOKEN_SECONDS });
    } catch (err) {
      throw sentFailure(err);
    }
  }

  // Turns calls off, unbinds and deletes the agent, deletes the sender profile, then removes the tenant. Each step treats "already
  // gone" as done, so a failed delete can be run again. A Sent refusal keeps the tenant.
  async function remove(tenantId: string): Promise<{ ok: true }> {
    const tenant = await require_(tenantId);
    if (tenant.profileId) {
      const profile = sent.forProfile(tenant.profileId);
      try {
        if (tenant.number) {
          const number = await profile.getVoiceNumber(tenant.number);
          if (number) await profile.setVoiceNumber(tenant.number, { status: 'INACTIVE', ...(number.agentId && { agentId: null }) });
        }
        if (tenant.agentId) await profile.deleteAgent(tenant.agentId);
        await sent.organization.deleteProfile(tenant.profileId);
      } catch (err) {
        throw sentFailure(err);
      }
    }
    await store.deleteTenant(tenant.id);
    return { ok: true };
  }

  return { create, retry, updateLimits, updateSettings, update, suspend: (tenantId: string) => setSuspended(tenantId, true), resume: (tenantId: string) => setSuspended(tenantId, false), refresh, reconcile, rotateCallbackSecret, testCallback, voiceToken, remove, detail };
}

export const sameLimits = (a: LimitsView, b: LimitsView): boolean =>
  a.maxConcurrentCalls === b.maxConcurrentCalls &&
  a.maxCallSeconds === b.maxCallSeconds &&
  JSON.stringify(a.allowedCountries === null ? null : [...a.allowedCountries].sort()) === JSON.stringify(b.allowedCountries === null ? null : [...b.allowedCountries].sort());

export type Tenants = ReturnType<typeof createTenants>;
