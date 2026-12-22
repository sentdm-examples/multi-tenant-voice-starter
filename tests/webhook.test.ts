import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { signPayload } from '../src/signature';
import { callEvent, createTestApp, deliver, fakeSecret, makeTenant, newEventId, ts, WEBHOOK_SECRET, webhookRequest, type TestApp } from './helpers';

const OLD_SECRET = fakeSecret('old-secret');

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp();
});
afterEach(async () => {
  await app.close();
});

const callId = 'call_abc-1';

describe('verification', () => {
  test('without a configured secret the endpoint answers 503', async () => {
    const bare = await createTestApp({ webhookSecrets: [] });
    const response = await bare.webhook(webhookRequest(bare, {}));
    assert.equal(response.status, 503);
    await bare.close();
  });

  test('a bad signature answers 401 and changes nothing', async () => {
    const { number, profileId, tenant } = await makeTenant(app);
    const body = callEvent({ event: 'call.initiated', accountId: profileId, callId, number });
    const { status } = await deliver(app, body, { secret: fakeSecret('wrong') });
    assert.equal(status, 401);
    assert.equal(await app.store.getCall(tenant.id, callId), undefined);
  });

  test('missing signature headers answer 400', async () => {
    const response = await app.webhook(new Request('https://voice.example.com/webhooks/sent', { method: 'POST', body: '{}' }));
    assert.equal(response.status, 400);
  });

  test('an old timestamp is refused as a replay', async () => {
    const { number, profileId } = await makeTenant(app);
    const old = String(Math.floor(app.clock.now / 1000) - 400);
    const { status } = await deliver(app, callEvent({ event: 'call.initiated', accountId: profileId, callId, number }), { timestamp: old });
    assert.equal(status, 401);
  });

  test('the raw bytes are verified, so a reformatted body fails', async () => {
    const { number, profileId } = await makeTenant(app);
    const body = callEvent({ event: 'call.initiated', accountId: profileId, callId, number });
    const raw = JSON.stringify(body);
    const id = newEventId();
    const request = new Request('https://voice.example.com/webhooks/sent', {
      method: 'POST',
      headers: { 'webhook-id': id, 'webhook-timestamp': ts(app), 'webhook-signature': signPayload(raw, id, ts(app), WEBHOOK_SECRET) },
      body: JSON.stringify(body, null, 2),
    });
    assert.equal((await app.webhook(request)).status, 401);
  });

  test('a version 1 delivery verifies with the webhook id and deduplicates on the event id', async () => {
    const { number, profileId, tenant } = await makeTenant(app);
    const raw = JSON.stringify(callEvent({ event: 'call.completed', accountId: profileId, callId, number, price: 0.5, duration: 10 }));
    const send = () =>
      app.webhook(
        new Request('https://voice.example.com/webhooks/sent', {
          method: 'POST',
          headers: {
            'x-webhook-id': 'cfg_1',
            'x-webhook-event-id': 'evt_1',
            'x-webhook-timestamp': ts(app),
            'x-webhook-attempt': '1',
            'x-webhook-signature': signPayload(raw, 'cfg_1', ts(app), WEBHOOK_SECRET),
          },
          body: raw,
        }),
      );
    assert.equal(((await (await send()).json()) as { duplicate: boolean }).duplicate, false);
    assert.equal(((await (await send()).json()) as { duplicate: boolean }).duplicate, true);
    assert.equal((await app.store.getCall(tenant.id, callId))?.price, 0.5);
  });

  test('a version 1 replay with a swapped unsigned event id is still a duplicate, and another body is a new event', async () => {
    const { number, profileId } = await makeTenant(app);
    const raw = JSON.stringify(callEvent({ event: 'call.completed', accountId: profileId, callId, number, price: 0.5, duration: 10 }));
    const send = (eventId: string, bytes = raw) =>
      app.webhook(
        new Request('https://voice.example.com/webhooks/sent', {
          method: 'POST',
          headers: {
            'x-webhook-id': 'cfg_1',
            'x-webhook-event-id': eventId,
            'x-webhook-timestamp': ts(app),
            'x-webhook-signature': signPayload(bytes, 'cfg_1', ts(app), WEBHOOK_SECRET),
          },
          body: bytes,
        }),
      );
    assert.equal(((await (await send('evt_1')).json()) as { duplicate: boolean }).duplicate, false);
    assert.equal(((await (await send('evt_swapped')).json()) as { duplicate: boolean }).duplicate, true);
    const later = JSON.stringify(callEvent({ event: 'call.completed', accountId: profileId, callId, number, price: 0.9, duration: 12 }));
    assert.equal(((await (await send('evt_1', later)).json()) as { duplicate: boolean }).duplicate, false);
  });

  test('during a secret rotation a delivery signed with either secret is accepted', async () => {
    const rotating = await createTestApp({ webhookSecrets: [OLD_SECRET, WEBHOOK_SECRET] });
    const { number, profileId } = await makeTenant(rotating);
    const body = callEvent({ event: 'call.initiated', accountId: profileId, callId, number });
    assert.equal((await deliver(rotating, body)).status, 200);
    assert.equal((await deliver(rotating, { ...body }, { secret: OLD_SECRET })).status, 200);
    await rotating.close();
  });
});

describe('what a signed delivery does', () => {
  test('a call goes through its whole life and the tenant sees it', async () => {
    const { number, profileId, tenant } = await makeTenant(app);
    const send = (event: string, extra = {}) => deliver(app, callEvent({ event, accountId: profileId, callId, number, mode: 'agent', agentId: 'agent_1', ...extra }));
    await send('call.initiated');
    await send('call.answered');
    await send('call.agent_connected');
    assert.equal(await app.store.countLive(tenant.id, new Date(app.clock.now), 3900), 1);
    await send('call.completed', { duration: 125, price: 0.0525, updatedAt: '2026-12-15T12:02:05Z' });
    const call = (await app.store.getCall(tenant.id, callId))!;
    assert.equal(call.status, 'completed');
    assert.equal(call.mode, 'agent');
    assert.equal(call.agentId, 'agent_1');
    assert.equal(call.agentConnected, true);
    assert.equal(call.durationSeconds, 125);
    assert.equal(call.price, 0.0525);
    assert.equal(await app.store.countLive(tenant.id, new Date(app.clock.now), 3900), 0);
  });

  test('a delivery that is repeated is applied once', async () => {
    const { number, profileId, tenant } = await makeTenant(app);
    const body = callEvent({ event: 'call.completed', accountId: profileId, callId, number, duration: 30, price: 0.02 });
    const first = await deliver(app, body, { id: 'msg_same' });
    const second = await deliver(app, body, { id: 'msg_same' });
    const third = await deliver(app, body, { id: 'msg_same' });
    assert.deepEqual([first.body.duplicate, second.body.duplicate, third.body.duplicate], [false, true, true]);
    assert.equal([first, second, third].every((r) => r.status === 200), true);
    assert.equal((await app.store.usage(tenant.id, new Date(0))).price, 0.02);
    assert.equal((await app.store.usage(tenant.id, new Date(0))).calls, 1);
  });

  test('two different deliveries of the same state are separate events but one call', async () => {
    const { number, profileId, tenant } = await makeTenant(app);
    const body = callEvent({ event: 'call.answered', accountId: profileId, callId, number });
    await deliver(app, body);
    await deliver(app, body);
    assert.equal((await app.store.listCalls(tenant.id, { limit: 10 })).length, 1);
  });

  test('events that arrive out of order end in the right state', async () => {
    const { number, profileId, tenant } = await makeTenant(app);
    const send = (event: string, extra = {}) => deliver(app, callEvent({ event, accountId: profileId, callId, number, ...extra }));
    await send('call.completed', { duration: 9, price: 0.3 });
    await send('call.answered');
    await send('call.initiated');
    const call = (await app.store.getCall(tenant.id, callId))!;
    assert.equal(call.status, 'completed');
    assert.equal(call.price, 0.3);
    assert.equal(await app.store.countLive(tenant.id, new Date(app.clock.now), 3900), 0);
  });

  test('a failure carries its reason', async () => {
    const { number, profileId, tenant } = await makeTenant(app);
    await deliver(app, callEvent({ event: 'call.failed', accountId: profileId, callId, number, mode: 'agent', reason: 'agent_busy' }));
    const call = (await app.store.getCall(tenant.id, callId))!;
    assert.equal(call.status, 'failed');
    assert.equal(call.failureReason, 'agent_busy');
    assert.equal((await app.store.usage(tenant.id, new Date(0))).limitHits, 1);
  });

  test('a recording event is acknowledged and stores no call', async () => {
    const { number, profileId, tenant } = await makeTenant(app);
    const { status, body } = await deliver(app, callEvent({ event: 'call.recording_ready', accountId: profileId, callId, number }));
    assert.equal(status, 200);
    assert.equal(body.attributed, true);
    assert.equal((await app.store.listCalls(tenant.id, { limit: 10 })).length, 0);
  });
});

describe('attribution', () => {
  test('an event for a profile no tenant owns is kept apart and answered 200', async () => {
    const { number } = await makeTenant(app);
    const { status, body } = await deliver(app, callEvent({ event: 'call.initiated', accountId: 'org-own-account', callId, number }));
    assert.equal(status, 200);
    assert.equal(body.attributed, false);
    const held = await app.store.listUnattributed(10);
    assert.equal(held.length, 1);
    assert.equal(held[0]?.accountId, 'org-own-account');
  });

  test('an event that names one tenant profile and another tenant number is applied to neither', async () => {
    const a = await makeTenant(app, { name: 'A Dental' });
    const b = await makeTenant(app, { name: 'B Fitness' });
    const { body } = await deliver(app, callEvent({ event: 'call.completed', accountId: a.profileId, callId, number: b.number, price: 5 }));
    assert.equal(body.attributed, false);
    assert.equal(await app.store.getCall(a.tenant.id, callId), undefined);
    assert.equal(await app.store.getCall(b.tenant.id, callId), undefined);
    assert.equal((await app.store.listUnattributed(5))[0]?.reason, "the number is not this tenant's");
  });

  test('the same call id from two profiles never merges into one tenant', async () => {
    const a = await makeTenant(app, { name: 'A Dental' });
    const b = await makeTenant(app, { name: 'B Fitness' });
    await deliver(app, callEvent({ event: 'call.initiated', accountId: a.profileId, callId, number: a.number }));
    await deliver(app, callEvent({ event: 'call.completed', accountId: b.profileId, callId, number: b.number, price: 7, duration: 3 }));
    assert.equal((await app.store.getCall(a.tenant.id, callId))?.status, 'initiated');
    assert.equal(await app.store.getCall(b.tenant.id, callId), undefined);
  });

  test('events of different tenants are counted for each tenant only', async () => {
    const a = await makeTenant(app, { name: 'A Dental' });
    const b = await makeTenant(app, { name: 'B Fitness' });
    await deliver(app, callEvent({ event: 'call.completed', accountId: a.profileId, callId: 'call_a', number: a.number, price: 1, duration: 60 }));
    await deliver(app, callEvent({ event: 'call.completed', accountId: b.profileId, callId: 'call_b', number: b.number, price: 2, duration: 120 }));
    assert.equal((await app.store.usage(a.tenant.id, new Date(0))).price, 1);
    assert.equal((await app.store.usage(b.tenant.id, new Date(0))).price, 2);
  });
});

describe('events the app does not use', () => {
  test('other event families are acknowledged and ignored', async () => {
    const { status, body } = await deliver(app, { field: 'message', event: 'message.delivered', payload: { account_id: 'x' } });
    assert.equal(status, 200);
    assert.ok(body.ignored);
  });

  test('a signed call event it cannot read answers 200, so Sent does not retry it', async () => {
    const { number, profileId } = await makeTenant(app);
    for (const body of [
      { field: 'call', event: 'call.unknown', payload: { account_id: profileId, call_id: 'c', number } },
      { field: 'call', event: 'call.completed', payload: { account_id: profileId, number } },
      { field: 'call', event: 'call.completed', payload: { account_id: profileId, call_id: 'c', number: 'not a number' } },
      { field: 'call', event: 'call.completed' },
      'nope',
      [],
    ]) {
      const { status } = await deliver(app, body);
      assert.equal(status, 200, JSON.stringify(body));
    }
    const raw = await app.webhook(webhookRequest(app, null, { raw: 'not json' }));
    assert.equal(raw.status, 200);
  });

  test('a value that is not a number is dropped from the event instead of stored', async () => {
    const { number, profileId, tenant } = await makeTenant(app);
    await deliver(app, { ...callEvent({ event: 'call.completed', accountId: profileId, callId, number }), payload: { ...callEvent({ event: 'call.completed', accountId: profileId, callId, number }).payload, price: 'free', duration_seconds: -4 } });
    const call = (await app.store.getCall(tenant.id, callId))!;
    assert.equal(call.price, null);
    assert.equal(call.durationSeconds, null);
  });
});

test('a failure to store the event is not swallowed, so Sent delivers it again', async () => {
  const { number, profileId } = await makeTenant(app);
  const failing: typeof app.store = Object.assign(Object.create(app.store), {
    applyCallEvent: async () => {
      throw new Error('database down');
    },
  });
  const { createWebhook } = await import('../src/webhook');
  const handler = createWebhook({ store: failing, config: app.config, now: () => app.clock.now });
  await assert.rejects(handler(webhookRequest(app, callEvent({ event: 'call.initiated', accountId: profileId, callId, number }))), /database down/);
});
