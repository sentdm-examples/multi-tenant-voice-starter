import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { PublicConfig, TenantList, TenantSummary, TenantTotals } from '../lib/client/types';
import { callbackUrlFor, type Config } from './config';
import { ApiError } from './errors';
import { clientAddress, HttpError, json, readJson, sameOrigin, UNKNOWN_ADDRESS } from './http';
import { createLimiter } from './rate-limiter';
import { createPlatformSetup } from './platform';
import { staleAfterSeconds } from './policy';
import { createSessionCodec } from './sessions';
import { callView, buildSummary, usageView } from './views';
import type { Store } from './store';
import { EMPTY_USAGE } from './store';
import type { Tenants } from './tenants';
import type { Sent } from './sent';

const LOGIN_FAILURES = 5;
const LOGIN_WINDOW_MS = 5 * 60_000;
const OPERATOR_SIGN_IN_FAILED = 'The password is not correct.';
const TOO_MANY = 'Too many failed sign-in attempts. Wait a few minutes and try again.';
const USAGE_DAYS = 30;
const MAX_CALL_LIST = 100;

export interface ApiDeps {
  store: Store;
  sent: Sent;
  tenants: Tenants;
  config: Config;
  now: () => number;
}

export type Api = (req: Request) => Promise<Response>;

const decodeId = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const compareSalt = randomBytes(16);
const digest = (value: string) => scryptSync(value, compareSalt, 32);
const safeEqual = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

const isJson = (req: Request) => (req.headers.get('content-type') ?? '').toLowerCase().split(';')[0]?.trim() === 'application/json';

const notFound = () => json({ error: 'Not found.' }, 404);

const LIMIT_KEYS = ['maxConcurrentCalls', 'allowedCountries', 'maxCallSeconds'] as const;
const SETTING_KEYS = ['greeting', 'forwardNumber'] as const;
const hasAny = (body: Record<string, unknown>, keys: readonly string[]) => keys.some((key) => key in body);

export function createApi(deps: ApiDeps): Api {
  const { store, tenants, config, now } = deps;
  const codec = createSessionCodec(config.sessionSecret, config.operatorPassword);
  const setup = createPlatformSetup({ sent: deps.sent, config, now });
  const byAddress = createLimiter(LOGIN_FAILURES, LOGIN_WINDOW_MS, now);
  const overall = createLimiter(LOGIN_FAILURES, LOGIN_WINDOW_MS, now);

  const publicConfig = (): PublicConfig => ({
    platformName: config.platformName,
    sandbox: config.sandbox,
    callbackUrl: config.publicBaseUrl ? callbackUrlFor(config.publicBaseUrl) : null,
    accountCallCap: config.accountCallCap,
    defaults: { maxConcurrentCalls: config.defaultMaxConcurrentCalls, allowedCountries: config.defaultAllowedCountries, maxCallSeconds: config.defaultMaxCallSeconds },
  });

  // Every attempt is counted before the password is compared and only a success takes it back. Counting after would let a burst
  // of parallel guesses pass the check while the counter is still low. Without a known client address only the overall counter applies.
  async function operatorLogin(req: Request): Promise<Response> {
    const address = clientAddress(req, config.trustProxy);
    const known = address !== UNKNOWN_ADDRESS;
    const { password } = await readJson(req);
    if (typeof password !== 'string' || password === '') throw new ApiError(400, 'Enter the password.');
    const addressAllowed = known ? byAddress.hit(address) : true;
    const overallAllowed = overall.hit('operator');
    if (!addressAllowed || !overallAllowed) return json({ error: TOO_MANY, code: 'too_many_attempts' }, 429, { 'retry-after': String(LOGIN_WINDOW_MS / 1000) });
    if (!safeEqual(password, config.operatorPassword)) return json({ error: OPERATOR_SIGN_IN_FAILED }, 401);
    if (known) byAddress.reset(address);
    overall.reset('operator');
    return json({ ok: true }, 200, { 'set-cookie': codec.operatorCookie(req, now()) });
  }

  async function listTenants(): Promise<TenantList> {
    const since = new Date(now() - USAGE_DAYS * 24 * 60 * 60_000);
    const [rows, usage, live] = await Promise.all([store.listTenants(), store.usageByTenant(since), store.liveByTenant(new Date(now()))]);
    const summaries: TenantSummary[] = rows.map((row) => buildSummary(row, { usage: usage.get(row.id) ?? EMPTY_USAGE, live: live.get(row.id) ?? 0 }));
    const total = { ...EMPTY_USAGE };
    for (const value of usage.values()) {
      total.calls += value.calls;
      total.completed += value.completed;
      total.failed += value.failed;
      total.rejected += value.rejected;
      total.limitHits += value.limitHits;
      total.accountCapHits += value.accountCapHits;
      total.seconds += value.seconds;
      total.price += value.price;
    }
    const count = (status: TenantSummary['status']) => summaries.filter((tenant) => tenant.status === status).length;
    const totals: TenantTotals = {
      tenants: summaries.length,
      ready: count('ready'),
      needsAttention: count('needs_attention'),
      provisioning: count('provisioning'),
      failed: count('failed'),
      live: summaries.reduce((sum, tenant) => sum + tenant.live, 0),
      committedCalls: summaries.reduce((sum, tenant) => sum + tenant.limits.maxConcurrentCalls, 0),
      accountCallCap: config.accountCallCap,
      usage30d: { ...usageView(total), price: Math.round(total.price * 1e6) / 1e6 },
    };
    return { tenants: summaries, totals };
  }

  async function operatorRoute(req: Request, method: string, parts: string[]): Promise<Response> {
    if (parts[0] === 'session' && method === 'GET') return json({ signedIn: codec.readOperator(req.headers.get('cookie'), now()) });
    if (parts[0] === 'login' && method === 'POST') return operatorLogin(req);
    if (parts[0] === 'logout' && method === 'POST') return json({ ok: true }, 200, { 'set-cookie': codec.clearOperatorCookie(req) });

    if (!codec.readOperator(req.headers.get('cookie'), now())) return json({ error: 'Sign in as the operator to continue.' }, 401);

    if (parts[0] === 'setup' && parts.length === 1 && method === 'GET') return json(await setup.read());
    if (parts[0] === 'setup' && parts[1] === 'refresh' && method === 'POST') return json(await setup.refresh());
    if (parts[0] === 'unattributed' && method === 'GET') return json({ events: await store.listUnattributed(50) });
    if (parts[0] !== 'tenants') return notFound();

    if (parts.length === 1) {
      if (method === 'GET') return json(await listTenants());
      if (method === 'POST') return json(await tenants.create(await readJson(req)), 201);
      return notFound();
    }

    const tenantId = decodeId(parts[1] as string);
    const action = parts[2];
    if (parts.length === 2) {
      if (method === 'GET') {
        const tenant = await store.getTenant(tenantId);
        return tenant ? json(await tenants.detail(tenant)) : json({ error: 'Tenant not found.' }, 404);
      }
      if (method === 'PATCH') {
        const body = await readJson(req);
        if (!hasAny(body, LIMIT_KEYS) && !hasAny(body, SETTING_KEYS)) throw new ApiError(400, 'Send maxConcurrentCalls, allowedCountries, maxCallSeconds, greeting or forwardNumber.', { code: 'nothing_to_change' });
        let result = null;
        if (hasAny(body, LIMIT_KEYS)) result = await tenants.updateLimits(tenantId, body);
        if (hasAny(body, SETTING_KEYS)) result = await tenants.updateSettings(tenantId, body);
        return json(result);
      }
      if (method === 'DELETE') return json(await tenants.remove(tenantId));
      return notFound();
    }

    if (parts.length === 3 && method === 'GET' && action === 'calls') {
      const tenant = await store.getTenant(tenantId);
      if (!tenant) return json({ error: 'Tenant not found.' }, 404);
      const url = new URL(req.url);
      const limit = Math.min(MAX_CALL_LIST, Math.max(1, Number(url.searchParams.get('limit') ?? 25) || 25));
      const status = url.searchParams.get('status');
      const allowed = ['initiated', 'answered', 'completed', 'failed', 'rejected'] as const;
      const filter = allowed.find((candidate) => candidate === status);
      return json({ calls: (await store.listCalls(tenant.id, { limit, ...(filter && { status: filter }) })).map((call) => callView(call, now(), staleAfterSeconds(tenant))) });
    }

    if (parts.length === 3 && method === 'POST') {
      if (action === 'retry') return json(await tenants.retry(tenantId));
      if (action === 'refresh') return json(await tenants.refresh(tenantId));
      if (action === 'reconcile') return json(await tenants.reconcile(tenantId));
      if (action === 'suspend') return json(await tenants.suspend(tenantId));
      if (action === 'resume') return json(await tenants.resume(tenantId));
      if (action === 'rotate-callback-secret') return json(await tenants.rotateCallbackSecret(tenantId));
      if (action === 'test-callback') return json(await tenants.testCallback(tenantId));
      // The browser SDK takes the token as text. The identity and the expiry are in headers, because the token itself is opaque.
      if (action === 'voice-token') {
        const minted = await tenants.voiceToken(tenantId, await readJson(req));
        return new Response(minted.token, {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-voice-identity': minted.identity, 'x-voice-number': minted.number, 'x-voice-expires-at': minted.expiresAt },
        });
      }
    }
    return notFound();
  }

  return async function api(req) {
    try {
      const url = new URL(req.url);
      const method = req.method.toUpperCase();
      if (!url.pathname.startsWith('/api/')) return notFound();
      if (method !== 'GET' && method !== 'HEAD') {
        if (!isJson(req)) return json({ error: 'Send the request as application/json.' }, 415);
        if (!sameOrigin(req)) return json({ error: 'The request came from another site.' }, 403);
      }
      const parts = url.pathname.slice('/api/'.length).split('/').filter(Boolean);
      if (parts[0] === 'config' && method === 'GET') return json(publicConfig());
      if (parts[0] === 'operator') return await operatorRoute(req, method, parts.slice(1));
      return notFound();
    } catch (err) {
      if (err instanceof ApiError) return json(err.body(), err.status);
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      throw err;
    }
  };
}
