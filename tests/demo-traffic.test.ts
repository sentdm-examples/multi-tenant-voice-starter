import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DEMO_CALLS, DEMO_TENANTS } from '../scripts/demo-data';
import { runDemoTraffic } from '../scripts/demo-traffic';
import { parseCountryList, validateLimits, validateTenant } from '../lib/client/validate';
import { normalizeCountries, countryOf } from '../src/countries';
import { run as simulate } from '../scripts/simulate';

describe('the demo data', () => {
  test('every demo call names a demo tenant and the limits are what the story needs', () => {
    const names = DEMO_TENANTS.map((t) => t.input.name);
    for (const call of DEMO_CALLS) assert.ok(names.includes(call.tenant), call.tenant);
    const [dental, fitness, realty] = DEMO_TENANTS.map((t) => t.input);
    assert.equal(dental?.routing, 'agent');
    assert.equal(dental?.maxConcurrentCalls, 2);
    assert.equal(fitness?.maxConcurrentCalls, 1);
    assert.ok(realty?.allowedCountries?.includes('GB'));
  });

  test('every demo number belongs to the country its story says, and the callers are fictional', () => {
    for (const tenant of DEMO_TENANTS) {
      assert.equal(countryOf(tenant.input.forwardNumber), 'US');
      assert.ok(normalizeCountries(tenant.input.allowedCountries).ok);
    }
    for (const call of DEMO_CALLS) {
      if (call.peer && /\+1\d{3}5550/.test(call.peer)) assert.equal(countryOf(call.peer), call.peer.startsWith('+1416') ? 'CA' : 'US');
    }
    const groups = DEMO_CALLS.filter((c) => c.tenant === 'Maple Street Dental');
    assert.equal(groups.length, 3);
  });

  test('the story has a call over the limit, a country outside the list and a hidden caller', () => {
    const labels = DEMO_CALLS.map((c) => c.label).join('|');
    assert.match(labels, /limit of 2/);
    assert.match(labels, /not in the list/);
    assert.ok(DEMO_CALLS.some((c) => c.peer === null));
    assert.ok(DEMO_CALLS.some((c) => c.duplicate));
  });
});

function fakeApp() {
  const requests: { url: string; method: string; body: unknown; cookie: string | null }[] = [];
  const numbers = new Map<string, string>();
  const fetchFake = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const body = init.body ? JSON.parse(String(init.body)) : null;
    const headers = new Headers(init.headers);
    requests.push({ url, method: init.method ?? 'GET', body, cookie: headers.get('cookie') });
    const json = (value: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...extra } });
    if (url.endsWith('/api/operator/login')) return json({ ok: true }, 200, { 'set-cookie': 'operator_session=abc.def; HttpOnly' });
    if (url.endsWith('/api/operator/tenants') && init.method === 'POST') {
      const number = `+1212555010${numbers.size}`;
      numbers.set(body.name, number);
      return json({ tenant: { id: `id-${numbers.size}`, number } }, 201);
    }
    if (url.endsWith('/refresh')) return json({});
    if (url.endsWith('/__mock/calls')) return json(body.number === numbers.get('Maple Street Dental') && body.peer === '+12125550143' ? { outcome: 'agent_busy' } : body.peer === null ? { outcome: 'rejected', reason: 'declined' } : { outcome: 'agent' });
    if (url.endsWith('/api/operator/tenants')) return json({ tenants: [{ name: 'x' }] });
    return json({}, 404);
  }) as typeof fetch;
  return { fetchFake, requests, numbers };
}

describe('runDemoTraffic', () => {
  test('signs in, creates the tenants in order, then places every call once with the tenant number', async () => {
    const app = fakeApp();
    const logs: string[] = [];
    const result = await runDemoTraffic({ fetch: app.fetchFake, appUrl: 'http://app', mockUrl: 'http://mock', operatorPassword: 'pw', sleep: async () => undefined, log: (line) => logs.push(line) });
    const creates = app.requests.filter((r) => r.url.endsWith('/api/operator/tenants') && r.method === 'POST');
    assert.deepEqual(creates.map((r) => (r.body as { name: string }).name), DEMO_TENANTS.map((t) => t.input.name));
    assert.ok(creates.every((r) => r.cookie === 'operator_session=abc.def'));
    const calls = app.requests.filter((r) => r.url.endsWith('/__mock/calls'));
    assert.equal(calls.length, DEMO_CALLS.length);
    assert.equal(calls[0] && (calls[0].body as { number: string }).number, app.numbers.get('Maple Street Dental'));
    assert.equal(result.lines.length, DEMO_CALLS.length);
    assert.match(result.lines[2] ?? '', /third caller at the limit of 2.*turned away by Sent, agent_busy/);
    assert.match(result.lines.at(-1) ?? '', /caller who hides the number: turned away by this app, declined/);
    assert.equal(result.tenants.length, 1);
    assert.equal(logs.length, 3);
  });

  test('a sign in that fails stops before any tenant is created', async () => {
    const fetchFake = (async () => new Response('{}', { status: 401 })) as typeof fetch;
    await assert.rejects(runDemoTraffic({ fetch: fetchFake, appUrl: 'http://app', mockUrl: 'http://mock', operatorPassword: 'pw', sleep: async () => undefined, log: () => undefined }), /sign in failed with 401/);
  });

  test('a tenant that cannot be created stops the run with the reason', async () => {
    const fetchFake = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/login')) return new Response('{}', { status: 200, headers: { 'set-cookie': 'operator_session=x; Path=/' } });
      return new Response(JSON.stringify({ error: 'PUBLIC_BASE_URL is not set' }), { status: 409 });
    }) as typeof fetch;
    await assert.rejects(runDemoTraffic({ fetch: fetchFake, appUrl: 'http://app', mockUrl: 'http://mock', operatorPassword: 'pw', sleep: async () => undefined, log: () => undefined }), /Maple Street Dental failed: PUBLIC_BASE_URL is not set/);
  });
});

describe('the form checks mirror the API', () => {
  test('country lists are split on commas and spaces and deduplicated', () => {
    assert.deepEqual(parseCountryList('us, ca  US'), ['US', 'CA']);
    assert.equal(parseCountryList(' , '), null);
    assert.equal(parseCountryList(''), null);
  });

  test('limits are checked against the same ranges as the server', () => {
    const ok = validateLimits({ maxConcurrentCalls: '3', allowedCountries: 'us', maxCallSeconds: '600' }, 50);
    assert.deepEqual(ok.value, { maxConcurrentCalls: 3, allowedCountries: ['US'], maxCallSeconds: 600 });
    const bad = validateLimits({ maxConcurrentCalls: '51', allowedCountries: 'USA', maxCallSeconds: '30' }, 50);
    assert.equal(bad.value, null);
    assert.deepEqual(Object.keys(bad.errors).sort(), ['allowedCountries', 'maxCallSeconds', 'maxConcurrentCalls']);
    assert.equal(validateLimits({ maxConcurrentCalls: '', allowedCountries: '', maxCallSeconds: '600' }, 50).value, null);
    assert.equal(validateLimits({ maxConcurrentCalls: '2', allowedCountries: '', maxCallSeconds: '600' }, 50).value?.allowedCountries, null);
  });

  test('a tenant form needs a desk for calls this app answers and refuses a number with an area code', () => {
    const base = { name: 'Maple', forwardNumber: '', number: '', areaCode: '', websocketUrl: '', routing: 'callback' as const };
    assert.ok(validateTenant(base).forwardNumber);
    assert.deepEqual(validateTenant({ ...base, forwardNumber: '+12125550199' }), {});
    assert.ok(validateTenant({ ...base, name: 'M', forwardNumber: '+12125550199' }).name);
    assert.ok(validateTenant({ ...base, forwardNumber: '+12125550199', number: '+12125550100', areaCode: '212' }).areaCode);
    assert.ok(validateTenant({ ...base, forwardNumber: '+12125550199', areaCode: '21' }).areaCode);
    assert.ok(validateTenant({ ...base, forwardNumber: '+12125550199', websocketUrl: 'ws://x' }).websocketUrl);
    assert.deepEqual(validateTenant({ ...base, routing: 'agent' }), {});
  });
});

describe('npm run simulate', () => {
  const capture = () => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, deps: { log: (l: string) => out.push(l), error: (l: string) => err.push(l) } };
  };
  const jsonFetch = (answer: unknown, seen: { url: string; body: unknown }[] = []) =>
    (async (input: string | URL | Request, init: RequestInit = {}) => {
      seen.push({ url: String(input), body: init.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify(answer), { status: 200 });
    }) as typeof fetch;

  test('call posts the call to the mock, once for each --count', async () => {
    const c = capture();
    const seen: { url: string; body: unknown }[] = [];
    const code = await simulate(['call', '+12125550100', '--peer', '+442079460123', '--count', '3', '--duration', '100', '--duplicate'], {}, { ...c.deps, fetch: jsonFetch({ outcome: 'agent' }, seen) });
    assert.equal(code, 0);
    assert.equal(seen.length, 3);
    assert.deepEqual(seen[0], { url: 'http://127.0.0.1:4010/__mock/calls', body: { number: '+12125550100', peer: '+442079460123', direction: 'inbound', durationMs: 100, duplicate: true } });
    assert.equal(c.out.length, 3);
  });

  test('outbound and a custom mock address are honoured, and the address can come from the environment', async () => {
    const seen: { url: string; body: unknown }[] = [];
    await simulate(['call', '+12125550100', '--outbound', '--mock', 'http://localhost:9/'], {}, { ...capture().deps, fetch: jsonFetch({}, seen) });
    assert.equal(seen[0]?.url, 'http://localhost:9/__mock/calls');
    assert.equal(seen[0] && (seen[0].body as { direction: string }).direction, 'outbound');
    await simulate(['state'], { MOCK_SENT_URL: 'http://env:1' }, { ...capture().deps, fetch: jsonFetch({ calls: 0 }, seen) });
    assert.equal(seen.at(-1)?.url, 'http://env:1/__mock/state');
  });

  test('a mock that answers with an error makes the command fail', async () => {
    assert.equal(await simulate(['call', '+19995550100'], {}, { ...capture().deps, fetch: jsonFetch({ error: 'No voice number' }) }), 1);
  });

  test('bad input and a mock that is not running are explained', async () => {
    const bad = capture();
    assert.equal(await simulate(['call', '+12125550100', '--count', '0'], {}, { ...bad.deps, fetch: jsonFetch({}) }), 1);
    assert.match(bad.err.join('\n'), /--count/);
    const down = capture();
    const refused = (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch;
    assert.equal(await simulate(['state'], {}, { ...down.deps, fetch: refused }), 1);
    assert.match(down.err.join('\n'), /Is "npm run demo" or "npm run mock:sent" running/);
    const none = capture();
    assert.equal(await simulate([], {}, none.deps), 1);
    assert.equal(await simulate(['--help'], {}, capture().deps), 0);
    assert.equal(await simulate(['--wat'], {}, capture().deps), 1);
    assert.equal(await simulate(['call'], {}, capture().deps), 1);
  });
});
