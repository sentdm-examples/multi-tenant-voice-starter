import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import SentDm from '@sentdm/sentdm';
import { ApiError } from '../src/errors';
import { callEvent, createTestApp, deliver, makeTenant, PUBLIC_URL, type TestApp } from './helpers';

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp();
});
afterEach(async () => {
  await app.close();
});

const reject = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof ApiError, String(err));
    return err;
  }
  assert.fail('expected the call to fail');
};

describe('creating a tenant with an agent', () => {
  test('creates the profile, the agent with its limits, and the number bound to the agent', async () => {
    const { created, tenant } = await makeTenant(app, { maxConcurrentCalls: 4, allowedCountries: ['US', 'CA'], maxCallSeconds: 1800, greeting: 'Maple Street Dental, how can I help?' });
    // Sent still moves the number to the agent, so the tenant is not ready yet.
    assert.equal(created.tenant.status, 'provisioning');
    assert.match(created.tenant.statusDetail, /moving the number to the agent/);
    assert.equal(tenant.profileId, 'profile-1');
    const agent = [...app.sent.agents.values()][0]!;
    assert.deepEqual(agent.limits, { maxConcurrentCalls: 4, allowedCountries: ['US', 'CA'], maxCallSeconds: 1800 });
    assert.equal(agent.spec.greeting, 'Maple Street Dental, how can I help?');
    assert.equal(agent.spec.forwardNumber, '+12125550199');
    const [add] = app.sent.ofOp('addVoiceNumber');
    assert.equal(add?.args.agentId, tenant.agentId);
    assert.equal(add?.args.callbackUrl, `${PUBLIC_URL}/voice/callback`);
    assert.equal(tenant.routesTo, 'agent_pending');
  });

  test('every voice request carries the sender profile of the tenant it is for', async () => {
    const a = await makeTenant(app, { name: 'A Dental' });
    const b = await makeTenant(app, { name: 'B Fitness' });
    await app.tenants.updateLimits(a.tenant.id, { maxConcurrentCalls: 9 });
    await app.tenants.refresh(b.tenant.id);
    await app.tenants.testCallback(a.tenant.id);
    const voice = app.sent.requests.filter((request) => request.op !== 'createProfile' && request.op !== 'deleteProfile' && request.op !== 'listWebhooks');
    assert.ok(voice.length >= 8);
    for (const request of voice) assert.ok(request.profileId, `${request.op} had no profile`);
    assert.deepEqual(app.sent.ofOp('createAgent').map((r) => r.profileId), [a.profileId, b.profileId]);
    assert.ok(app.sent.ofOp('updateAgent').every((r) => r.profileId === a.profileId));
    assert.ok(app.sent.ofOp('getAgent').every((r) => r.profileId === b.profileId));
  });

  test('two tenants get their own profile, agent, number and callback secret', async () => {
    const a = await makeTenant(app, { name: 'A Dental' });
    const b = await makeTenant(app, { name: 'B Fitness' });
    assert.notEqual(a.profileId, b.profileId);
    assert.notEqual(a.tenant.agentId, b.tenant.agentId);
    assert.notEqual(a.number, b.number);
    assert.notEqual(a.secret, b.secret);
    assert.equal(app.sent.agents.size, 2);
  });

  test('the callback secret is stored sealed and never in clear', async () => {
    const { tenant, secret } = await makeTenant(app);
    assert.ok(tenant.callbackSecret);
    assert.ok(!tenant.callbackSecret.includes(secret));
    assert.equal(app.secretBox.open(tenant.callbackSecret, `${tenant.id}|${tenant.number}`), secret);
    const view = JSON.stringify(await app.tenants.detail(tenant));
    assert.ok(!view.includes(secret));
    assert.ok(!view.includes(tenant.callbackSecret));
  });

  test('the agent signing secret is returned once, and only for an agent that is connected to', async () => {
    const plain = await app.tenants.create({ name: 'Plain Agent', routing: 'agent' });
    assert.equal(plain.agentSigningSecret, null);
    const websocket = await app.tenants.create({ name: 'Websocket Agent', routing: 'agent', websocketUrl: 'wss://agent.example.com/calls' });
    assert.match(websocket.agentSigningSecret ?? '', /^whsec_/);
    assert.ok(!JSON.stringify(await app.tenants.detail((await app.store.getTenant(websocket.tenant.id))!)).includes(websocket.agentSigningSecret!));
  });

  test('a number the tenant holds is used as given, and an area code asks for a new one', async () => {
    await app.tenants.create({ name: 'Own Number', routing: 'agent', number: '+12125550123' });
    assert.equal(app.sent.ofOp('addVoiceNumber')[0]?.args.number, '+12125550123');
    await app.tenants.create({ name: 'New Number', routing: 'agent', areaCode: '415' });
    assert.equal(app.sent.ofOp('addVoiceNumber')[1]?.args.areaCode, '415');
    assert.equal(app.sent.ofOp('addVoiceNumber')[1]?.args.number, null);
  });

  test('the organization pays by default, and a tenant can pay for itself', async () => {
    await makeTenant(app, { name: 'Default Billing' });
    await makeTenant(app, { name: 'Own Billing', billing: 'tenant' });
    assert.deepEqual(app.sent.ofOp('createProfile').map((r) => r.args.billing), ['organization', 'tenant']);
  });

  test('a new tenant starts from the platform defaults', async () => {
    const { tenant } = await makeTenant(app);
    assert.equal(tenant.maxConcurrentCalls, 3);
    assert.deepEqual(tenant.allowedCountries, ['US']);
    assert.equal(tenant.maxCallSeconds, 3600);
  });

  test('allowed countries can be cleared to allow every country', async () => {
    const { tenant } = await makeTenant(app, { allowedCountries: [] });
    assert.equal(tenant.allowedCountries, null);
    assert.equal([...app.sent.agents.values()][0]?.limits.allowedCountries, null);
  });
});

describe('creating a tenant that this app answers', () => {
  test('creates no agent and needs a desk number', async () => {
    const { tenant } = await makeTenant(app, { routing: 'callback' });
    assert.equal(tenant.agentId, null);
    assert.equal(app.sent.agents.size, 0);
    assert.equal(app.sent.ofOp('addVoiceNumber')[0]?.args.agentId, null);
    assert.equal(tenant.routesTo, 'callback');
  });

  test('refuses a callback tenant without a desk number', async () => {
    const err = await reject(app.tenants.create({ name: 'No Desk', routing: 'callback' }));
    assert.equal(err.status, 400);
    assert.equal(err.details.code, 'forward_number_required');
    assert.equal(app.sent.requests.length, 0);
  });
});

describe('validation', () => {
  const invalid: [string, Record<string, unknown>, string][] = [
    ['a short name', { name: 'A', routing: 'agent' }, 'invalid_name'],
    ['a long name', { name: 'x'.repeat(41), routing: 'agent' }, 'invalid_name'],
    ['no routing', { name: 'Valid Name' }, 'invalid_routing'],
    ['a made up routing', { name: 'Valid Name', routing: 'bot' }, 'invalid_routing'],
    ['a made up billing', { name: 'Valid Name', routing: 'agent', billing: 'free' }, 'invalid_billing'],
    ['zero concurrent calls', { name: 'Valid Name', routing: 'agent', maxConcurrentCalls: 0 }, 'invalid_max_concurrent_calls'],
    ['more concurrent calls than the account cap', { name: 'Valid Name', routing: 'agent', maxConcurrentCalls: 51 }, 'invalid_max_concurrent_calls'],
    ['a fractional limit', { name: 'Valid Name', routing: 'agent', maxConcurrentCalls: 2.5 }, 'invalid_max_concurrent_calls'],
    ['a limit as text', { name: 'Valid Name', routing: 'agent', maxConcurrentCalls: '3' }, 'invalid_max_concurrent_calls'],
    ['a call length under a minute', { name: 'Valid Name', routing: 'agent', maxCallSeconds: 59 }, 'invalid_max_call_seconds'],
    ['a call length over four hours', { name: 'Valid Name', routing: 'agent', maxCallSeconds: 14_401 }, 'invalid_max_call_seconds'],
    ['a country that does not exist', { name: 'Valid Name', routing: 'agent', allowedCountries: ['US', 'ZZ'] }, 'invalid_allowed_countries'],
    ['a ws address', { name: 'Valid Name', routing: 'agent', websocketUrl: 'ws://agent.example.com' }, 'invalid_websocket_url'],
    ['credentials in the agent address', { name: 'Valid Name', routing: 'agent', websocketUrl: 'wss://user:pw@agent.example.com' }, 'invalid_websocket_url'],
    ['an agent address on a callback tenant', { name: 'Valid Name', routing: 'callback', forwardNumber: '+12125550199', websocketUrl: 'wss://agent.example.com' }, 'invalid_websocket_url'],
    ['a desk that is not E.164', { name: 'Valid Name', routing: 'agent', forwardNumber: '212 555 0199' }, 'invalid_number'],
    ['a number and an area code', { name: 'Valid Name', routing: 'agent', number: '+12125550123', areaCode: '212' }, 'number_and_area_code'],
    ['an area code that is not three digits', { name: 'Valid Name', routing: 'agent', areaCode: '21' }, 'invalid_area_code'],
    ['a very long greeting', { name: 'Valid Name', routing: 'agent', greeting: 'x'.repeat(4097) }, 'invalid_greeting'],
  ];
  for (const [label, input, code] of invalid) {
    test(`refuses ${label} before anything is sent to Sent`, async () => {
      const err = await reject(app.tenants.create(input));
      assert.equal(err.status, 400);
      assert.equal(err.details.code, code);
      assert.equal(app.sent.requests.length, 0);
      assert.equal((await app.store.listTenants()).length, 0);
    });
  }

  test('a name that is taken answers 409', async () => {
    await makeTenant(app);
    const err = await reject(app.tenants.create({ name: '  maple street   dental', routing: 'agent' }));
    assert.equal(err.status, 409);
    assert.equal(err.details.code, 'name_taken');
  });

  test('a number another tenant uses answers 409 without asking Sent', async () => {
    const { number } = await makeTenant(app);
    const before = app.sent.requests.length;
    const err = await reject(app.tenants.create({ name: 'Other Tenant', routing: 'agent', number }));
    assert.equal(err.status, 409);
    assert.equal(err.details.code, 'number_taken');
    assert.equal(app.sent.requests.length, before);
  });

  test('without PUBLIC_BASE_URL setup stops with a clear error and a failed tenant to retry', async () => {
    const bare = await createTestApp({ publicBaseUrl: '' });
    const err = await reject(bare.tenants.create({ name: 'No Address', routing: 'agent' }));
    assert.equal(err.status, 409);
    assert.equal(err.details.code, 'public_url_missing');
    assert.equal(bare.sent.requests.length, 0);
    assert.equal((await bare.store.listTenants())[0]?.status, 'failed');
    await bare.close();
  });
});

describe('a failed setup', () => {
  test('stops at the failing step, is marked failed with a readable reason, and keeps what was done', async () => {
    app.sent.failNext('addVoiceNumber', new SentDm.ConflictError(409, { error: { code: 'BUSINESS_031', message: 'x' } }, 'x', new Headers()));
    const err = await reject(app.tenants.create({ name: 'Half Done', routing: 'agent' }));
    assert.equal(err.status, 409);
    assert.equal(err.details.code, 'BUSINESS_031');
    assert.match(err.details.fix ?? '', /own voice agent/);
    const tenant = (await app.store.listTenants())[0]!;
    assert.equal(tenant.status, 'failed');
    assert.ok(tenant.profileId);
    assert.ok(tenant.agentId);
    assert.equal(tenant.number, null);
    assert.ok(((err.details.extra?.tenant ?? {}) as { id?: string }).id);
  });

  test('a retry continues from the failing step and reuses the idempotency keys', async () => {
    app.sent.failNext('addVoiceNumber');
    await reject(app.tenants.create({ name: 'Half Done', routing: 'agent' }));
    const failed = (await app.store.listTenants())[0]!;
    const result = await app.tenants.retry(failed.id);
    assert.equal(app.sent.ofOp('createProfile').length, 1);
    assert.equal(app.sent.ofOp('createAgent').length, 1);
    assert.equal(app.sent.ofOp('addVoiceNumber').length, 2);
    assert.equal(app.sent.profiles.size, 1);
    assert.equal(app.sent.agents.size, 1);
    assert.notEqual(result.tenant.status, 'failed');
    assert.equal((await app.store.getTenant(failed.id))?.createAttempts, 2);
  });

  test('a failure at the profile step retries from the start', async () => {
    app.sent.failNext('createProfile');
    await reject(app.tenants.create({ name: 'No Profile', routing: 'agent' }));
    const failed = (await app.store.listTenants())[0]!;
    assert.equal(failed.profileId, null);
    await app.tenants.retry(failed.id);
    assert.equal(app.sent.ofOp('createProfile').length, 2);
    assert.equal(app.sent.ofOp('createProfile')[0]?.args.idempotencyKey, app.sent.ofOp('createProfile')[1]?.args.idempotencyKey);
  });

  test('only a failed tenant can be retried', async () => {
    const { tenant } = await makeTenant(app);
    assert.equal((await reject(app.tenants.retry(tenant.id))).status, 409);
    assert.equal((await reject(app.tenants.retry('missing'))).status, 404);
  });

  test('Sent refusing a request with details names the fields', async () => {
    const refusal = new SentDm.BadRequestError(400, { error: { code: 'VALIDATION_001', message: 'The agent is invalid', details: { 'limits.max_concurrent_calls': ['Must be at most 50.'] } } }, 'x', new Headers());
    app.sent.failNext('createAgent', refusal);
    const err = await reject(app.tenants.create({ name: 'Too Many', routing: 'agent' }));
    assert.equal(err.status, 400);
    assert.match(err.message, /limits\.max_concurrent_calls: Must be at most 50\./);
  });
});

describe('changing limits', () => {
  test('pushes the whole limits object to the agent and then saves it', async () => {
    const { tenant } = await makeTenant(app);
    const detail = await app.tenants.updateLimits(tenant.id, { maxConcurrentCalls: 8 });
    const [update] = app.sent.ofOp('updateAgent');
    assert.deepEqual(update && (update.args.change as { limits: unknown }).limits, { maxConcurrentCalls: 8, allowedCountries: ['US'], maxCallSeconds: 3600 });
    assert.equal(detail.limits.maxConcurrentCalls, 8);
    assert.equal(detail.limitsInSync, true);
    assert.equal((await app.store.getTenant(tenant.id))?.maxConcurrentCalls, 8);
  });

  test('when Sent refuses, nothing changes here', async () => {
    const { tenant } = await makeTenant(app);
    app.sent.failNext('updateAgent');
    const err = await reject(app.tenants.updateLimits(tenant.id, { maxConcurrentCalls: 8 }));
    assert.equal(err.status, 502);
    assert.equal((await app.store.getTenant(tenant.id))?.maxConcurrentCalls, 3);
  });

  test('a tenant that this app answers changes limits without any Sent request', async () => {
    const { tenant } = await makeTenant(app, { routing: 'callback' });
    const before = app.sent.requests.length;
    const detail = await app.tenants.updateLimits(tenant.id, { allowedCountries: ['GB'], maxConcurrentCalls: 1 });
    assert.equal(app.sent.requests.length, before);
    assert.deepEqual(detail.limits.allowedCountries, ['GB']);
    assert.equal(detail.enforcedBy, 'app');
  });

  test('values outside the rules are refused and the tenant stays as it was', async () => {
    const { tenant } = await makeTenant(app);
    for (const input of [{ maxConcurrentCalls: 0 }, { maxConcurrentCalls: 51 }, { maxCallSeconds: 10 }, { allowedCountries: ['XX'] }]) {
      assert.equal((await reject(app.tenants.updateLimits(tenant.id, input))).status, 400, JSON.stringify(input));
    }
    assert.equal(app.sent.ofOp('updateAgent').length, 0);
  });

  test('an unknown tenant answers 404', async () => {
    assert.equal((await reject(app.tenants.updateLimits('missing', { maxConcurrentCalls: 2 }))).status, 404);
  });

  test('the new limit applies to the next call question', async () => {
    const { tenant } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    await app.tenants.updateLimits(tenant.id, { maxConcurrentCalls: 2 });
    assert.equal((await app.store.getTenant(tenant.id))?.maxConcurrentCalls, 2);
  });
});

describe('changing the desk and the greeting', () => {
  test('writes both to the agent, which uses the desk as its only transfer target and its fallback', async () => {
    const { tenant } = await makeTenant(app);
    await app.tenants.updateSettings(tenant.id, { greeting: 'Hello from Maple Street', forwardNumber: '+12125550155' });
    const agent = [...app.sent.agents.values()][0]!;
    assert.equal(agent.spec.greeting, 'Hello from Maple Street');
    assert.equal(agent.spec.forwardNumber, '+12125550155');
    assert.equal((await app.store.getTenant(tenant.id))?.forwardNumber, '+12125550155');
  });

  test('a callback tenant cannot lose its desk', async () => {
    const { tenant } = await makeTenant(app, { routing: 'callback' });
    assert.equal((await reject(app.tenants.updateSettings(tenant.id, { forwardNumber: '' }))).details.code, 'forward_number_required');
  });

  test('an empty change is refused', async () => {
    const { tenant } = await makeTenant(app);
    assert.equal((await reject(app.tenants.updateSettings(tenant.id, {}))).details.code, 'nothing_to_change');
  });
});

describe('suspend and resume', () => {
  test('suspending turns calls away here and turns the number off at Sent', async () => {
    const { tenant, number } = await makeTenant(app);
    const detail = await app.tenants.suspend(tenant.id);
    assert.equal(detail.suspended, true);
    assert.equal(detail.status, 'needs_attention');
    assert.equal(app.sent.numbers.get(number)?.status, 'INACTIVE');
  });

  test('when Sent fails the tenant is still suspended here and the error says so', async () => {
    const { tenant } = await makeTenant(app);
    app.sent.failNext('setVoiceNumber');
    const err = await reject(app.tenants.suspend(tenant.id));
    assert.match(err.message, /suspended here, but Sent did not turn its number off/);
    assert.equal((await app.store.getTenant(tenant.id))?.suspended, true);
  });

  test('resuming turns the number back on first and only then lifts the suspension', async () => {
    const { tenant, number } = await makeTenant(app);
    await app.tenants.suspend(tenant.id);
    app.sent.failNext('setVoiceNumber');
    await reject(app.tenants.resume(tenant.id));
    assert.equal((await app.store.getTenant(tenant.id))?.suspended, true);
    const detail = await app.tenants.resume(tenant.id);
    assert.equal(detail.suspended, false);
    assert.equal(app.sent.numbers.get(number)?.status, 'ACTIVE');
  });
});

describe('refresh, reconcile, rotate and test', () => {
  test('refresh notices when Sent holds other limits than the console', async () => {
    const { tenant } = await makeTenant(app);
    [...app.sent.agents.values()][0]!.limits = { maxConcurrentCalls: 40, allowedCountries: null, maxCallSeconds: 3600 };
    const detail = await app.tenants.refresh(tenant.id);
    assert.equal(detail.limitsInSync, false);
    assert.match(detail.limitsError ?? '', /different limits/);
    assert.equal(detail.status, 'needs_attention');
    await app.tenants.updateLimits(tenant.id, {});
  });

  test('pushing the limits again clears the drift', async () => {
    const { tenant } = await makeTenant(app);
    [...app.sent.agents.values()][0]!.limits = { maxConcurrentCalls: 40, allowedCountries: null, maxCallSeconds: 3600 };
    await app.tenants.refresh(tenant.id);
    const detail = await app.tenants.updateLimits(tenant.id, { maxConcurrentCalls: 3 });
    assert.equal(detail.limitsInSync, true);
    assert.equal([...app.sent.agents.values()][0]?.limits.maxConcurrentCalls, 3);
  });

  test('refresh reads where calls are routed, so a pending move settles', async () => {
    const { tenant, number } = await makeTenant(app);
    assert.equal((await app.store.getTenant(tenant.id))?.routesTo, 'agent_pending');
    assert.equal((await app.tenants.refresh(tenant.id)).status, 'provisioning');
    app.sent.numbers.get(number)!.routesTo = 'agent';
    assert.equal((await app.tenants.refresh(tenant.id)).status, 'ready');
  });

  test('refresh reports a number that no longer routes to the agent', async () => {
    const { tenant, number } = await makeTenant(app);
    app.sent.numbers.get(number)!.routesTo = 'callback';
    const detail = await app.tenants.refresh(tenant.id);
    assert.equal(detail.status, 'needs_attention');
    assert.match(detail.statusDetail, /not to the agent/);
  });

  test('reconcile settles a call whose end event never arrived', async () => {
    const { tenant, number, profileId } = await makeTenant(app, { routing: 'callback' });
    await deliver(app, callEvent({ event: 'call.initiated', accountId: profileId, callId: 'call_stuck', number }));
    assert.equal(await app.store.countLive(tenant.id, new Date(app.clock.now), 3900), 1);
    app.sent.calls.push({
      id: 'call_stuck', number, direction: 'inbound', mode: 'inapp', agentId: null, status: 'completed', peerMasked: '+1212***0142', peerCountry: 'US',
      failureReason: null, durationSeconds: 44, price: 0.02, startedAt: '2026-12-15T11:59:00Z', endedAt: '2026-12-15T11:59:44Z',
    });
    const { updated } = await app.tenants.reconcile(tenant.id);
    assert.equal(updated, 1);
    assert.equal(await app.store.countLive(tenant.id, new Date(app.clock.now), 3900), 0);
    assert.equal((await app.store.getCall(tenant.id, 'call_stuck'))?.price, 0.02);
    assert.equal(app.sent.ofOp('listCalls')[0]?.args.number, number);
  });

  test('rotating replaces the stored secret, and the old one stops working', async () => {
    const { tenant, number, secret } = await makeTenant(app);
    await app.tenants.rotateCallbackSecret(tenant.id);
    const fresh = app.sent.numbers.get(number)!.secret;
    assert.notEqual(fresh, secret);
    const row = (await app.store.getTenant(tenant.id))!;
    assert.equal(app.secretBox.open(row.callbackSecret!, `${row.id}|${row.number}`), fresh);
  });

  test('the callback test goes to Sent for this tenant number', async () => {
    const { tenant, number } = await makeTenant(app);
    assert.deepEqual(await app.tenants.testCallback(tenant.id), { outcome: 'ok', message: null });
    assert.equal(app.sent.ofOp('testCallback')[0]?.args.number, number);
  });

  test('a tenant with no number yet cannot be tested, rotated or reconciled', async () => {
    app.sent.failNext('addVoiceNumber');
    await reject(app.tenants.create({ name: 'No Number', routing: 'agent' }));
    const tenant = (await app.store.listTenants())[0]!;
    for (const action of [() => app.tenants.testCallback(tenant.id), () => app.tenants.rotateCallbackSecret(tenant.id), () => app.tenants.reconcile(tenant.id)]) {
      assert.equal((await reject(action())).details.code, 'no_number');
    }
  });
});

describe('deleting a tenant', () => {
  test('turns the number off, unbinds and deletes the agent, deletes the profile and forgets the tenant', async () => {
    const { tenant, number } = await makeTenant(app);
    await app.tenants.remove(tenant.id);
    assert.equal(app.sent.numbers.get(number)?.status, 'INACTIVE');
    assert.equal(app.sent.numbers.get(number)?.agentId, null);
    assert.equal(app.sent.agents.size, 0);
    assert.equal(app.sent.profiles.size, 0);
    assert.equal(await app.store.getTenant(tenant.id), undefined);
    const ops = app.sent.requests.map((r) => r.op).filter((op) => ['setVoiceNumber', 'deleteAgent', 'deleteProfile'].includes(op));
    assert.deepEqual(ops, ['setVoiceNumber', 'deleteAgent', 'deleteProfile']);
  });

  test('a Sent refusal keeps the tenant, and a second try finishes the job', async () => {
    const { tenant } = await makeTenant(app);
    app.sent.failNext('deleteProfile');
    await reject(app.tenants.remove(tenant.id));
    assert.ok(await app.store.getTenant(tenant.id));
    await app.tenants.remove(tenant.id);
    assert.equal(await app.store.getTenant(tenant.id), undefined);
  });

  test('deleting one tenant leaves the other untouched', async () => {
    const a = await makeTenant(app, { name: 'A Dental' });
    const b = await makeTenant(app, { name: 'B Fitness' });
    await app.tenants.remove(a.tenant.id);
    assert.ok(await app.store.getTenant(b.tenant.id));
    assert.equal(app.sent.numbers.get(b.number)?.status, 'ACTIVE');
    assert.equal(app.sent.agents.size, 1);
    assert.ok(app.sent.profiles.has(b.profileId));
  });

  test('a tenant whose setup failed before it had a profile is just removed', async () => {
    app.sent.failNext('createProfile');
    await reject(app.tenants.create({ name: 'Never Made', routing: 'agent' }));
    const tenant = (await app.store.listTenants())[0]!;
    await app.tenants.remove(tenant.id);
    assert.equal((await app.store.listTenants()).length, 0);
    assert.equal(app.sent.ofOp('deleteProfile').length, 0);
  });
});
