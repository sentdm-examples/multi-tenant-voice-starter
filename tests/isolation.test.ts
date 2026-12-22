import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { secretContext } from '../src/secrets';
import { apiRequest, ask, callbackRequest, callEvent, createTestApp, deliver, makeTenant, operatorCookie, question, type TestApp } from './helpers';

// Two tenants on one platform. Nothing one tenant does or sends should change what the other sees or what the other is allowed.

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp();
});
afterEach(async () => {
  await app.close();
});

async function twoTenants() {
  const a = await makeTenant(app, { name: 'Maple Street Dental', routing: 'callback', maxConcurrentCalls: 1, allowedCountries: ['US'] });
  const b = await makeTenant(app, { name: 'Lakeside Fitness', routing: 'callback', maxConcurrentCalls: 2, allowedCountries: ['US', 'GB'] });
  return { a, b };
}

describe('limits are per tenant', () => {
  test('a tenant at its limit does not slow another tenant down', async () => {
    const { a, b } = await twoTenants();
    await ask(app, question({ number: a.number }), a.secret);
    assert.equal(((await ask(app, question({ number: a.number }), a.secret)).body.action as { reason: string }).reason, 'busy');
    for (let i = 0; i < 2; i++) assert.equal(((await ask(app, question({ number: b.number }), b.secret)).body.action as { action: string }).action, 'connectToNumber');
  });

  test('each tenant has its own country list', async () => {
    const { a, b } = await twoTenants();
    const gb = (number: string) => question({ number, from: { kind: 'number', number: '+442079460123' } });
    assert.equal(((await ask(app, gb(a.number), a.secret)).body.action as { action: string }).action, 'reject');
    assert.equal(((await ask(app, gb(b.number), b.secret)).body.action as { action: string }).action, 'connectToNumber');
  });

  test('changing one tenant limits leaves the other tenant limits alone', async () => {
    const { a, b } = await twoTenants();
    await app.tenants.updateLimits(a.tenant.id, { maxConcurrentCalls: 20, allowedCountries: ['FR'] });
    const other = (await app.store.getTenant(b.tenant.id))!;
    assert.equal(other.maxConcurrentCalls, 2);
    assert.deepEqual(other.allowedCountries, ['US', 'GB']);
  });

  test('suspending one tenant turns away only its calls', async () => {
    const { a, b } = await twoTenants();
    await app.tenants.suspend(a.tenant.id);
    assert.equal(((await ask(app, question({ number: a.number }), a.secret)).body.action as { action: string }).action, 'reject');
    assert.equal(((await ask(app, question({ number: b.number }), b.secret)).body.action as { action: string }).action, 'connectToNumber');
  });

  test('the live count of a tenant comes from its own calls, whatever the other tenant is doing', async () => {
    const { a, b } = await twoTenants();
    await Promise.all([...Array.from({ length: 5 }, () => ask(app, question({ number: a.number }), a.secret)), ...Array.from({ length: 5 }, () => ask(app, question({ number: b.number }), b.secret))]);
    const now = new Date(app.clock.now);
    assert.equal(await app.store.countLive(a.tenant.id, now, 3900), 1);
    assert.equal(await app.store.countLive(b.tenant.id, now, 3900), 2);
  });
});

describe('the callback secret belongs to one number', () => {
  test('a question for tenant B signed with the secret of tenant A is refused', async () => {
    const { a, b } = await twoTenants();
    const response = await app.callback(callbackRequest(app, question({ number: b.number }), a.secret));
    assert.equal(response.status, 401);
  });

  test('a sealed secret copied from one tenant row to the other does not open', async () => {
    const { a, b } = await twoTenants();
    await app.store.updateTenant(b.tenant.id, { callbackSecret: a.tenant.callbackSecret }, new Date(app.clock.now));
    const response = await app.callback(callbackRequest(app, question({ number: b.number }), a.secret));
    assert.equal(response.status, 401);
    assert.equal(app.secretBox.open(a.tenant.callbackSecret!, secretContext(b.tenant)), null);
  });

  test('a secret rotated for one tenant does not change what the other verifies', async () => {
    const { a, b } = await twoTenants();
    await app.tenants.rotateCallbackSecret(a.tenant.id);
    assert.equal((await app.callback(callbackRequest(app, question({ number: a.number }), a.secret))).status, 401);
    assert.equal((await ask(app, question({ number: b.number }), b.secret)).status, 200);
  });
});

describe('events belong to the tenant whose profile sent them', () => {
  test('a completed event of A frees A only', async () => {
    const { a, b } = await twoTenants();
    const callA = question({ number: a.number });
    await ask(app, callA, a.secret);
    await ask(app, question({ number: b.number }), b.secret);
    await deliver(app, callEvent({ event: 'call.completed', accountId: a.profileId, callId: callA.callId, number: a.number }));
    const now = new Date(app.clock.now);
    assert.equal(await app.store.countLive(a.tenant.id, now, 3900), 0);
    assert.equal(await app.store.countLive(b.tenant.id, now, 3900), 1);
  });

  test('B cannot complete, fail or bill a call of A by naming its call id', async () => {
    const { a, b } = await twoTenants();
    const callA = question({ number: a.number });
    await ask(app, callA, a.secret);
    await deliver(app, callEvent({ event: 'call.completed', accountId: b.profileId, callId: callA.callId, number: b.number, price: 99, duration: 5000 }));
    const stored = (await app.store.getCall(a.tenant.id, callA.callId))!;
    assert.equal(stored.status, 'initiated');
    assert.equal(stored.price, null);
    assert.equal((await app.store.usage(a.tenant.id, new Date(0))).price, 0);
  });

  test('usage is reported per tenant', async () => {
    const { a, b } = await twoTenants();
    await deliver(app, callEvent({ event: 'call.completed', accountId: a.profileId, callId: 'call_a1', number: a.number, price: 0.5, duration: 60 }));
    await deliver(app, callEvent({ event: 'call.completed', accountId: b.profileId, callId: 'call_b1', number: b.number, price: 1.5, duration: 180 }));
    const usage = await app.store.usageByTenant(new Date(0));
    assert.equal(usage.get(a.tenant.id)?.price, 0.5);
    assert.equal(usage.get(b.tenant.id)?.price, 1.5);
    assert.equal(usage.get(b.tenant.id)?.seconds, 180);
  });
});

describe('the operator API keeps tenants apart', () => {
  test('a tenant call list holds that tenant calls only', async () => {
    const { a, b } = await twoTenants();
    await ask(app, question({ number: a.number }), a.secret);
    await ask(app, question({ number: b.number }), b.secret);
    await ask(app, question({ number: b.number }), b.secret);
    const cookie = await operatorCookie(app);
    const listA = await (await app.api(apiRequest(`/api/operator/tenants/${a.tenant.id}/calls`, { cookie }))).json();
    const listB = await (await app.api(apiRequest(`/api/operator/tenants/${b.tenant.id}/calls`, { cookie }))).json();
    assert.equal(listA.calls.length, 1);
    assert.equal(listB.calls.length, 2);
    const idsA = new Set(listA.calls.map((c: { id: string }) => c.id));
    assert.ok(listB.calls.every((c: { id: string }) => !idsA.has(c.id)));
  });

  test('reconcile for one tenant reads only that tenant number and never touches the other', async () => {
    const { a, b } = await twoTenants();
    app.sent.calls.push({ id: 'call_b9', number: b.number, direction: 'inbound', mode: 'inapp', agentId: null, status: 'completed', peerMasked: null, peerCountry: null, failureReason: null, durationSeconds: 1, price: 1, startedAt: '2026-12-15T11:00:00Z', endedAt: '2026-12-15T11:00:01Z' });
    await app.tenants.reconcile(a.tenant.id);
    assert.equal(await app.store.getCall(a.tenant.id, 'call_b9'), undefined);
    assert.equal(await app.store.getCall(b.tenant.id, 'call_b9'), undefined);
    assert.equal(app.sent.ofOp('listCalls')[0]?.profileId, a.profileId);
  });

  test('deleting a tenant removes its calls and leaves the other tenant history', async () => {
    const { a, b } = await twoTenants();
    await ask(app, question({ number: a.number }), a.secret);
    await ask(app, question({ number: b.number }), b.secret);
    await app.tenants.remove(a.tenant.id);
    assert.equal((await app.store.listCalls(b.tenant.id, { limit: 5 })).length, 1);
    assert.equal((await app.store.listTenants()).length, 1);
  });
});
