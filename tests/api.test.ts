import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import type { TenantDetail, TenantList } from '../lib/client/types';
import { apiRequest, ask, callEvent, createTestApp, deliver, makeTenant, OPERATOR_PASSWORD, operatorCookie, question, type TestApp } from './helpers';

let app: TestApp;
let cookie: string;
beforeEach(async () => {
  app = await createTestApp();
  cookie = await operatorCookie(app);
});
afterEach(async () => {
  await app.close();
});

const call = async (path: string, options: Parameters<typeof apiRequest>[1] = {}) => {
  const response = await app.api(apiRequest(path, { cookie, ...options }));
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
};

describe('access', () => {
  test('config is public and carries no secret', async () => {
    const { status, body } = await call('/api/config', { cookie: '' });
    assert.equal(status, 200);
    assert.equal(body.platformName, 'Northwind Voice');
    assert.equal(body.callbackUrl, 'https://voice.example.com/voice/callback');
    assert.deepEqual(body.defaults, { maxConcurrentCalls: 3, allowedCountries: ['US'], maxCallSeconds: 3600 });
    const text = JSON.stringify(body);
    for (const secret of [OPERATOR_PASSWORD, 'test-session-secret', 'test-secrets-key']) assert.ok(!text.includes(secret));
  });

  test('every operator route answers 401 without a session', async () => {
    const routes: [string, string][] = [
      ['GET', '/api/operator/tenants'], ['POST', '/api/operator/tenants'], ['GET', '/api/operator/tenants/x'], ['PATCH', '/api/operator/tenants/x'], ['DELETE', '/api/operator/tenants/x'],
      ['GET', '/api/operator/tenants/x/calls'], ['POST', '/api/operator/tenants/x/retry'], ['POST', '/api/operator/tenants/x/suspend'], ['POST', '/api/operator/tenants/x/test-callback'],
      ['GET', '/api/operator/setup'], ['GET', '/api/operator/unattributed'],
    ];
    for (const [method, path] of routes) {
      const response = await app.api(apiRequest(path, { method, body: method === 'GET' ? undefined : {} }));
      assert.equal(response.status, 401, `${method} ${path}`);
    }
  });

  test('a forged or expired cookie is refused', async () => {
    const forged = await call('/api/operator/tenants', { cookie: 'operator_session=9999999999999.AAAA' });
    assert.equal(forged.status, 401);
    const real = await operatorCookie(app);
    app.clock.now += 13 * 60 * 60_000;
    assert.equal((await call('/api/operator/tenants', { cookie: real })).status, 401);
  });

  test('a changed operator password ends older sessions', async () => {
    const other = await createTestApp({ operatorPassword: 'another-operator-passphrase' });
    assert.equal((await other.api(apiRequest('/api/operator/tenants', { cookie }))).status, 401);
    await other.close();
  });

  test('sign in sets an HttpOnly cookie, and a wrong password is 401', async () => {
    const wrong = await app.api(apiRequest('/api/operator/login', { body: { password: 'nope' } }));
    assert.equal(wrong.status, 401);
    const right = await app.api(apiRequest('/api/operator/login', { body: { password: OPERATOR_PASSWORD } }));
    assert.equal(right.status, 200);
    assert.match(right.headers.get('set-cookie') ?? '', /HttpOnly; SameSite=Lax; Path=\/; Max-Age=43200; Secure/);
  });

  test('five wrong passwords lock sign in, even for the right password', async () => {
    for (let i = 0; i < 5; i++) assert.equal((await app.api(apiRequest('/api/operator/login', { body: { password: `bad-${i}` } }))).status, 401);
    const locked = await app.api(apiRequest('/api/operator/login', { body: { password: OPERATOR_PASSWORD } }));
    assert.equal(locked.status, 429);
    assert.equal(locked.headers.get('retry-after'), '300');
    app.clock.now += 5 * 60_000 + 1;
    assert.equal((await app.api(apiRequest('/api/operator/login', { body: { password: OPERATOR_PASSWORD } }))).status, 200);
  });

  test('writes need application/json and the same origin', async () => {
    const plain = await app.api(new Request('https://voice.example.com/api/operator/tenants', { method: 'POST', headers: { cookie, 'content-type': 'text/plain' }, body: '{}' }));
    assert.equal(plain.status, 415);
    const foreign = await app.api(apiRequest('/api/operator/tenants', { body: {}, cookie, headers: { origin: 'https://evil.example' } }));
    assert.equal(foreign.status, 403);
    const same = await app.api(apiRequest('/api/operator/tenants', { body: { name: 'A', routing: 'agent' }, cookie, headers: { origin: 'https://voice.example.com' } }));
    assert.equal(same.status, 400);
  });

  test('responses are not cacheable and unknown paths are 404', async () => {
    const { headers } = await call('/api/operator/tenants');
    assert.equal(headers.get('cache-control'), 'no-store');
    assert.equal((await call('/api/operator/nothing')).status, 404);
    assert.equal((await call('/api/nothing')).status, 404);
    assert.equal((await call('/other')).status, 404);
  });

  test('an invalid JSON body is 400', async () => {
    const response = await app.api(new Request('https://voice.example.com/api/operator/tenants', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{nope' }));
    assert.equal(response.status, 400);
  });
});

describe('tenants', () => {
  test('create answers 201 with the detail and the one time agent secret', async () => {
    const { status, body } = await call('/api/operator/tenants', { body: { name: 'Maple Street Dental', routing: 'agent', websocketUrl: 'wss://agent.example.com/calls' } });
    assert.equal(status, 201);
    const tenant = body.tenant as TenantDetail;
    assert.equal(tenant.name, 'Maple Street Dental');
    assert.equal(tenant.enforcedBy, 'sent_and_app');
    assert.match(body.agentSigningSecret, /^whsec_/);
    assert.equal(tenant.callbackUrl, 'https://voice.example.com/voice/callback');
    assert.ok(tenant.checks.length >= 5);
    assert.ok(!JSON.stringify(body.tenant).includes('whsec_'));
    const again = await call(`/api/operator/tenants/${tenant.id}`);
    assert.ok(!JSON.stringify(again.body).includes('agentSigningSecret'));
  });

  test('a failed create answers with the error and the failed tenant', async () => {
    app.sent.failNext('createAgent');
    const { status, body } = await call('/api/operator/tenants', { body: { name: 'Will Fail', routing: 'agent' } });
    assert.equal(status, 502);
    assert.equal(body.tenant.status, 'failed');
    const retry = await call(`/api/operator/tenants/${body.tenant.id}/retry`, { body: {} });
    assert.equal(retry.status, 200);
    assert.notEqual(retry.body.tenant.status, 'failed');
  });

  test('the list shows status, limits, live calls, 30 day usage and the committed total against the account cap', async () => {
    const a = await makeTenant(app, { name: 'A Dental', routing: 'callback', maxConcurrentCalls: 10 });
    await makeTenant(app, { name: 'B Fitness', routing: 'callback', maxConcurrentCalls: 45 });
    await ask(app, question({ number: a.number }), a.secret);
    const { body } = (await call('/api/operator/tenants')) as { body: TenantList };
    assert.equal(body.tenants.length, 2);
    assert.equal(body.totals.committedCalls, 55);
    assert.equal(body.totals.accountCallCap, 50);
    assert.equal(body.totals.live, 1);
    assert.equal(body.totals.usage30d.calls, 1);
    const first = body.tenants.find((t) => t.name === 'A Dental')!;
    assert.equal(first.live, 1);
    assert.equal(first.limits.maxConcurrentCalls, 10);
    assert.equal(first.status, 'ready');
  });

  test('the list never carries a secret', async () => {
    const t = await makeTenant(app);
    const text = JSON.stringify((await call('/api/operator/tenants')).body) + JSON.stringify((await call(`/api/operator/tenants/${t.tenant.id}`)).body);
    assert.ok(!text.includes(t.secret));
    assert.ok(!text.includes('callbackSecret'));
    assert.ok(!text.includes('whsec_'));
  });

  test('PATCH changes the limits and answers the new detail', async () => {
    const { tenant } = await makeTenant(app);
    const { status, body } = await call(`/api/operator/tenants/${tenant.id}`, { method: 'PATCH', body: { maxConcurrentCalls: 6, allowedCountries: ['us', 'gb'] } });
    assert.equal(status, 200);
    assert.deepEqual(body.limits, { maxConcurrentCalls: 6, allowedCountries: ['US', 'GB'], maxCallSeconds: 3600 });
  });

  test('PATCH changes the desk, and a PATCH with nothing to change is 400', async () => {
    const { tenant } = await makeTenant(app);
    const changed = await call(`/api/operator/tenants/${tenant.id}`, { method: 'PATCH', body: { forwardNumber: '+12125550155' } });
    assert.equal(changed.body.forwardNumber, '+12125550155');
    assert.equal((await call(`/api/operator/tenants/${tenant.id}`, { method: 'PATCH', body: { name: 'Renamed' } })).status, 400);
  });

  test('PATCH changes a limit and the desk in one body', async () => {
    const { tenant } = await makeTenant(app);
    const { status, body } = await call(`/api/operator/tenants/${tenant.id}`, { method: 'PATCH', body: { maxConcurrentCalls: 4, forwardNumber: '+12125550155' } });
    assert.equal(status, 200);
    assert.equal(body.limits.maxConcurrentCalls, 4);
    assert.equal(body.forwardNumber, '+12125550155');
  });

  test('a PATCH with one invalid part changes nothing, here or at Sent', async () => {
    const { tenant } = await makeTenant(app);
    const path = `/api/operator/tenants/${tenant.id}`;
    const saved = async () => {
      const { limits, greeting, forwardNumber } = (await call(path)).body;
      return { limits, greeting, forwardNumber };
    };
    const before = await saved();
    for (const [body, code] of [
      [{ maxConcurrentCalls: 4, forwardNumber: 'not a number' }, 'invalid_number'],
      [{ maxConcurrentCalls: 4, greeting: 'a'.repeat(4097) }, 'invalid_greeting'],
      [{ maxConcurrentCalls: 0, forwardNumber: '+12125550155' }, 'invalid_max_concurrent_calls'],
    ] as const) {
      const refused = await call(path, { method: 'PATCH', body });
      assert.equal(refused.status, 400, code);
      assert.equal(refused.body.code, code);
      assert.deepEqual(await saved(), before, code);
    }
    assert.equal(app.sent.ofOp('updateAgent').length, 0);
  });

  test('an unknown tenant is 404 on every route', async () => {
    for (const [method, path] of [['GET', ''], ['GET', '/calls'], ['DELETE', ''], ['POST', '/refresh'], ['POST', '/suspend'], ['POST', '/resume'], ['POST', '/retry'], ['POST', '/reconcile'], ['POST', '/rotate-callback-secret'], ['POST', '/test-callback']] as const) {
      const response = await call(`/api/operator/tenants/nope${path}`, { method, body: method === 'POST' || method === 'DELETE' ? {} : undefined });
      assert.equal(response.status, 404, `${method} ${path}`);
    }
    assert.equal((await call('/api/operator/tenants/nope', { method: 'PATCH', body: { maxConcurrentCalls: 4 } })).status, 404);
  });

  test('calls are listed for the tenant with the reason a call was turned away', async () => {
    const { number, secret, tenant } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    await ask(app, question({ number }), secret);
    await ask(app, question({ number }), secret);
    await ask(app, question({ number, from: { kind: 'number', number: '+442079460123' } }), secret);
    const { body } = await call(`/api/operator/tenants/${tenant.id}/calls`);
    assert.equal(body.calls.length, 3);
    const outcomes = body.calls.map((c: { outcome: string | null }) => c.outcome);
    assert.ok(outcomes.some((text: string | null) => text?.startsWith('Turned away at the concurrent call limit.')));
    assert.ok(outcomes.some((text: string | null) => text?.includes('country is not in the allowed list')));
    const rejected = await call(`/api/operator/tenants/${tenant.id}/calls?status=rejected&limit=1`);
    assert.equal(rejected.body.calls.length, 1);
    assert.equal(rejected.body.calls[0].status, 'rejected');
  });

  test('a failure reason from Sent is explained in the call list', async () => {
    const { number, profileId, tenant } = await makeTenant(app);
    await deliver(app, callEvent({ event: 'call.failed', accountId: profileId, callId: 'call_x', number, mode: 'agent', reason: 'agent_busy' }));
    const { body } = await call(`/api/operator/tenants/${tenant.id}/calls`);
    assert.match(body.calls[0].outcome, /maximum concurrent calls/);
  });

  test('suspend, resume, rotate, refresh, reconcile and test answer the tenant detail', async () => {
    const { tenant } = await makeTenant(app);
    assert.equal((await call(`/api/operator/tenants/${tenant.id}/suspend`, { body: {} })).body.suspended, true);
    assert.equal((await call(`/api/operator/tenants/${tenant.id}/resume`, { body: {} })).body.suspended, false);
    assert.equal((await call(`/api/operator/tenants/${tenant.id}/rotate-callback-secret`, { body: {} })).status, 200);
    assert.equal((await call(`/api/operator/tenants/${tenant.id}/refresh`, { body: {} })).status, 200);
    assert.equal((await call(`/api/operator/tenants/${tenant.id}/reconcile`, { body: {} })).body.updated, 0);
    assert.deepEqual((await call(`/api/operator/tenants/${tenant.id}/test-callback`, { body: {} })).body, { outcome: 'ok', message: null });
  });

  test('delete removes the tenant', async () => {
    const { tenant } = await makeTenant(app);
    assert.equal((await call(`/api/operator/tenants/${tenant.id}`, { method: 'DELETE', body: {} })).status, 200);
    assert.equal((await call(`/api/operator/tenants/${tenant.id}`)).status, 404);
  });

  test('a Sent outage on a read becomes a 502 with a sentence, not a stack trace', async () => {
    const { tenant } = await makeTenant(app);
    app.sent.failNext('getVoiceNumber');
    const { status, body } = await call(`/api/operator/tenants/${tenant.id}/refresh`, { body: {} });
    assert.equal(status, 502);
    assert.ok(typeof body.error === 'string' && !body.error.includes(' at '));
  });
});

describe('setup and unattributed events', () => {
  test('platform setup lists the key, the address, the secret and the webhook', async () => {
    const { body } = await call('/api/operator/setup');
    assert.deepEqual(body.items.map((i: { key: string }) => i.key), ['key', 'public_url', 'webhook_secret', 'webhook']);
    assert.equal(body.items.find((i: { key: string }) => i.key === 'webhook').state, 'pending');
    assert.equal(body.items.find((i: { key: string }) => i.key === 'webhook').next, 'npm run setup:webhook -- https://voice.example.com');
    assert.equal(body.canCreateTenants, true);
  });

  test('a webhook that is not inheritable is blocked, because it would miss every tenant call', async () => {
    app.sent.webhooks.push({ id: 'wh', url: 'https://voice.example.com/webhooks/sent', eventTypes: ['call'], inheritable: false, active: true });
    const { body } = await call('/api/operator/setup/refresh', { body: {} });
    const item = body.items.find((i: { key: string }) => i.key === 'webhook');
    assert.equal(item.state, 'blocked');
    assert.match(item.detail, /not inheritable/);
  });

  test('a webhook for call events that is inheritable and active is done', async () => {
    app.sent.webhooks.push({ id: 'wh', url: 'https://voice.example.com/webhooks/sent', eventTypes: ['call'], inheritable: true, active: true });
    const { body } = await call('/api/operator/setup/refresh', { body: {} });
    assert.equal(body.items.find((i: { key: string }) => i.key === 'webhook').state, 'done');
  });

  test('a webhook that Sent turned off, or that lacks the call type, is blocked', async () => {
    app.sent.webhooks.push({ id: 'wh', url: 'https://voice.example.com/webhooks/sent', eventTypes: ['call'], inheritable: true, active: false });
    assert.equal((await call('/api/operator/setup/refresh', { body: {} })).body.items[3].state, 'blocked');
    app.sent.webhooks[0] = { id: 'wh', url: 'https://voice.example.com/webhooks/sent', eventTypes: ['message'], inheritable: true, active: true };
    assert.match((await call('/api/operator/setup/refresh', { body: {} })).body.items[3].detail, /call event type/);
  });

  test('without a public address setup is blocked and says what to set', async () => {
    const bare = await createTestApp({ publicBaseUrl: '' });
    const bareCookie = await operatorCookie(bare);
    const response = await bare.api(apiRequest('/api/operator/setup', { cookie: bareCookie }));
    const body = await response.json();
    assert.equal(body.canCreateTenants, false);
    assert.match(body.items[1].next, /PUBLIC_BASE_URL/);
    await bare.close();
  });

  test('in sandbox mode the webhooks are not read from Sent', async () => {
    const sandbox = await createTestApp({ sandbox: true });
    const sandboxCookie = await operatorCookie(sandbox);
    await sandbox.api(apiRequest('/api/operator/setup', { cookie: sandboxCookie }));
    assert.equal(sandbox.sent.ofOp('listWebhooks').length, 0);
    await sandbox.close();
  });

  test('unattributed events are listed for the operator', async () => {
    const { number } = await makeTenant(app);
    await deliver(app, callEvent({ event: 'call.initiated', accountId: 'org', callId: 'call_z', number }));
    const { body } = await call('/api/operator/unattributed');
    assert.equal(body.events.length, 1);
    assert.equal(body.events[0].accountId, 'org');
  });
});
