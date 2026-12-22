import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { callbackRequest, callEvent, createTestApp, deliver, fakeSecret, makeTenant, newCallId, question, secretOf, ask, type TestApp } from './helpers';

let app: TestApp;
const actionOf = (answer: { body: Record<string, unknown> }) => (answer.body.action as { action: string }).action;
const T0 = '2026-12-15T12:00:00Z';
const sentRecord = (number: string, id: string, status: 'initiated' | 'answered' | 'completed' | 'failed', endedAt: string | null, startedAt: string = T0) => ({
  id, number, direction: 'inbound' as const, mode: 'inapp', agentId: null, status, peerMasked: '+1212***0142', peerCountry: 'US',
  failureReason: null, durationSeconds: endedAt ? 30 : null, price: endedAt ? 0.02 : null, startedAt, endedAt,
});
beforeEach(async () => {
  app = await createTestApp();
});
afterEach(async () => {
  await app.close();
});

const DESK = { action: { action: 'connectToNumber', number: '+12125550199', dialTimeoutSeconds: 30 } };

describe('signature and addressing', () => {
  test('a signed question for a known number is answered', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback' });
    const { status, body } = await ask(app, question({ number }), secret);
    assert.equal(status, 200);
    assert.deepEqual(body, DESK);
  });

  test('a wrong secret, an unsigned request and an unknown number all get the same 401 body', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback' });
    const wrong = await app.callback(callbackRequest(app, question({ number }), fakeSecret('wrong')));
    const unsigned = await app.callback(new Request('https://voice.example.com/voice/callback', { method: 'POST', body: JSON.stringify(question({ number })) }));
    const unknown = await app.callback(callbackRequest(app, question({ number: '+12125550177' }), secret));
    for (const response of [wrong, unsigned, unknown]) {
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), { error: 'Invalid signature' });
    }
  });

  test('a tampered body, an old timestamp and a replayed question from the future are refused', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback' });
    const good = callbackRequest(app, question({ number }), secret);
    const tampered = new Request(good.url, { method: 'POST', headers: good.headers, body: JSON.stringify({ ...question({ number }), from: { kind: 'number', number: '+12125550143' } }) });
    assert.equal((await app.callback(tampered)).status, 401);
    const old = String(Math.floor(app.clock.now / 1000) - 301);
    assert.equal((await app.callback(callbackRequest(app, question({ number }), secret, { timestamp: old }))).status, 401);
    const future = String(Math.floor(app.clock.now / 1000) + 301);
    assert.equal((await app.callback(callbackRequest(app, question({ number }), secret, { timestamp: future }))).status, 401);
  });

  test('a body that is not a question answers 400 before anything is looked up', async () => {
    const { secret } = await makeTenant(app, { routing: 'callback' });
    for (const raw of ['not json', '[]', '{}', JSON.stringify({ number: '+12125550100' })]) {
      const response = await app.callback(callbackRequest(app, raw, secret));
      assert.equal(response.status, 400, raw);
    }
  });

  test('a contract version other than 1 and an unknown question type are refused with 400', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback' });
    assert.equal((await ask(app, question({ number, version: '2' }), secret)).status, 400);
    assert.equal((await ask(app, question({ number, type: 'call.other' }), secret)).status, 400);
  });

  test('a call.input question ends the call, because this app plays no menus', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback' });
    const { status, body } = await ask(app, { ...question({ number }), type: 'call.input', digits: '1' } as ReturnType<typeof question>, secret);
    assert.equal(status, 200);
    assert.deepEqual(body, { action: { action: 'hangup' } });
    assert.equal((await app.store.listCalls((await app.store.getTenantByNumber(number))!.id, { limit: 5 })).length, 0);
  });

  test('an oversized body answers 413', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback' });
    const response = await app.callback(callbackRequest(app, { ...question({ number }), padding: 'x'.repeat(120_000) }, secret));
    assert.equal(response.status, 413);
  });
});

describe('routing', () => {
  test('an inbound call rings the tenant desk', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback', forwardNumber: '+12125550188' });
    const { body } = await ask(app, question({ number }), secret);
    assert.deepEqual(body, { action: { action: 'connectToNumber', number: '+12125550188', dialTimeoutSeconds: 30 } });
  });

  test('a call the tenant app places to a phone connects to that phone', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback' });
    const { body } = await ask(app, question({ number, direction: 'outbound' }), secret);
    assert.deepEqual(body, { action: { action: 'connectToNumber', number: '+12125550142' } });
  });

  test('a call the tenant app places to another app user rings that user', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback', allowedCountries: ['US'] });
    const { body } = await ask(app, question({ number, direction: 'outbound', to: { kind: 'user', identity: 'ben_2' } }), secret);
    assert.deepEqual(body, { action: { action: 'connectToUser', identity: 'ben_2' } });
  });

  test('a conference room and an odd identity have no route and are declined', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback' });
    for (const to of [{ kind: 'conference', name: 'standup' }, { kind: 'user', identity: 'bad identity!' }, { kind: 'anonymous' }]) {
      const { body } = await ask(app, question({ number, direction: 'outbound', to }), secret);
      assert.deepEqual(body, { action: { action: 'reject', reason: 'declined' } }, JSON.stringify(to));
    }
    const calls = await app.store.listCalls((await app.store.getTenantByNumber(number))!.id, { limit: 10 });
    assert.ok(calls.every((call) => call.decisionReason === 'unsupported'));
  });

  test('an inbound call to an agent tenant without a desk has no route and is declined', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'agent', forwardNumber: undefined });
    const { body } = await ask(app, question({ number }), secret);
    assert.deepEqual(body, { action: { action: 'reject', reason: 'declined' } });
  });
});

describe('allowed countries', () => {
  test('a caller from a country outside the list is declined and recorded', async () => {
    const { number, secret, tenant } = await makeTenant(app, { routing: 'callback', allowedCountries: ['US', 'CA'] });
    const gb = question({ number, from: { kind: 'number', number: '+442079460123' } });
    const { body } = await ask(app, gb, secret);
    assert.deepEqual(body, { action: { action: 'reject', reason: 'declined' } });
    const call = (await app.store.getCall(tenant.id, gb.callId))!;
    assert.equal(call.decisionReason, 'country_not_allowed');
    assert.equal(call.peerCountry, 'GB');
    assert.equal(call.peerMasked, '+4420****0123');
  });

  test('callers from listed countries are admitted, Canada included', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback', allowedCountries: ['US', 'CA'] });
    for (const from of ['+12125550142', '+14165550142']) {
      const { body } = await ask(app, question({ number, from: { kind: 'number', number: from } }), secret);
      assert.deepEqual(body, DESK, from);
    }
  });

  test('a hidden caller is declined while a list is set and admitted when every country is allowed', async () => {
    const strict = await makeTenant(app, { name: 'Strict', routing: 'callback', allowedCountries: ['US'] });
    const open = await makeTenant(app, { name: 'Open', routing: 'callback', allowedCountries: [] });
    const hidden = (number: string) => question({ number, from: { kind: 'anonymous' } });
    assert.deepEqual((await ask(app, hidden(strict.number), strict.secret)).body, { action: { action: 'reject', reason: 'declined' } });
    assert.deepEqual((await ask(app, hidden(open.number), open.secret)).body, DESK);
  });

  test('on an outbound call the dialed country is checked, not the app user', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback', allowedCountries: ['US'] });
    const abroad = question({ number, direction: 'outbound', to: { kind: 'number', number: '+442079460123' } });
    assert.deepEqual((await ask(app, abroad, secret)).body, { action: { action: 'reject', reason: 'declined' } });
    const home = question({ number, direction: 'outbound', to: { kind: 'number', number: '+12125550142' } });
    assert.deepEqual((await ask(app, home, secret)).body, { action: { action: 'connectToNumber', number: '+12125550142' } });
  });

  test('a country declined call does not use a concurrency slot', async () => {
    const { number, secret, tenant } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1, allowedCountries: ['US'] });
    for (let i = 0; i < 4; i++) await ask(app, question({ number, from: { kind: 'number', number: '+442079460123' } }), secret);
    assert.equal(await app.store.countLive(tenant.id, new Date(app.clock.now), 3900), 0);
    assert.deepEqual((await ask(app, question({ number }), secret)).body, DESK);
  });
});

describe('max concurrent calls', () => {
  test('the call over the limit is turned away as busy', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 2 });
    assert.deepEqual((await ask(app, question({ number }), secret)).body, DESK);
    assert.deepEqual((await ask(app, question({ number }), secret)).body, DESK);
    assert.deepEqual((await ask(app, question({ number }), secret)).body, { action: { action: 'reject', reason: 'busy' } });
  });

  test('a call that ends frees its slot through the webhook', async () => {
    const { number, secret, profileId } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    assert.deepEqual((await ask(app, first, secret)).body, DESK);
    assert.equal(((await ask(app, question({ number }), secret)).body.action as { reason: string }).reason, 'busy');
    const completed = await deliver(app, callEvent({ event: 'call.completed', accountId: profileId, callId: first.callId, number, duration: 20, price: 0.01 }));
    assert.equal(completed.body.attributed, true);
    assert.deepEqual((await ask(app, question({ number }), secret)).body, DESK);
  });

  test('a failed call frees its slot too', async () => {
    const { number, secret, profileId } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    await ask(app, first, secret);
    await deliver(app, callEvent({ event: 'call.failed', accountId: profileId, callId: first.callId, number, reason: 'no_answer' }));
    assert.deepEqual((await ask(app, question({ number }), secret)).body, DESK);
  });

  test('a repeated question for one call, as Sent retries it, is answered the same way and counts once', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    assert.deepEqual((await ask(app, first, secret)).body, DESK);
    const retry = await app.callback(callbackRequest(app, first, secret, { headers: { 'x-sent-retry': '1' } }));
    assert.deepEqual(await retry.json(), DESK);
    assert.deepEqual((await ask(app, question({ number }), secret)).body, { action: { action: 'reject', reason: 'busy' } });
  });

  test('a rejected call keeps its answer on retry even after a slot frees up', async () => {
    const { number, secret, profileId } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    const second = question({ number });
    await ask(app, first, secret);
    await ask(app, second, secret);
    await deliver(app, callEvent({ event: 'call.completed', accountId: profileId, callId: first.callId, number }));
    assert.deepEqual((await ask(app, second, secret)).body, { action: { action: 'reject', reason: 'busy' } });
  });

  test('ten calls at the same moment admit exactly the limit', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 4 });
    const answers = await Promise.all(Array.from({ length: 10 }, () => ask(app, question({ number }), secret)));
    const admitted = answers.filter((a) => (a.body.action as { action: string }).action === 'connectToNumber');
    assert.equal(admitted.length, 4);
    assert.equal(answers.length - admitted.length, 6);
  });

  test('an answered call whose end never arrived stops holding a slot after the stale window', async () => {
    const { number, secret, profileId } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1, maxCallSeconds: 600 });
    const first = question({ number });
    await ask(app, first, secret);
    await deliver(app, callEvent({ event: 'call.answered', accountId: profileId, callId: first.callId, number }));
    app.sent.calls.push(sentRecord(number, first.callId, 'answered', null));
    app.clock.now += 899_000;
    assert.equal(((await ask(app, question({ number }), secret)).body.action as { action: string }).action, 'reject');
    app.clock.now += 2_000;
    assert.equal(((await ask(app, question({ number }), secret)).body.action as { action: string }).action, 'connectToNumber');
  });

  test('a call that stays initiated, and that Sent still lists as live, keeps its slot until the stale limit', async () => {
    const { number, secret, tenant } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1, maxCallSeconds: 3600 });
    const first = question({ number });
    await ask(app, first, secret);
    app.sent.calls.push(sentRecord(number, first.callId, 'initiated', null, '2026-12-15T12:00:00Z'));
    for (const seconds of [121, 164, 1000, 3800]) {
      app.clock.now = Date.parse('2026-12-15T12:00:00Z') + seconds * 1000;
      assert.equal(actionOf(await ask(app, question({ number }), secret)), 'reject', `at ${seconds} s`);
    }
    app.clock.now = Date.parse('2026-12-15T12:00:00Z') + 3901 * 1000;
    assert.equal(actionOf(await ask(app, question({ number }), secret)), 'connectToNumber');
    assert.equal((await app.store.getCall(tenant.id, first.callId))?.status, 'initiated');
  });

  test('calls over the limit are counted as limit hits in usage', async () => {
    const { number, secret, tenant } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    await ask(app, question({ number }), secret);
    await ask(app, question({ number }), secret);
    await ask(app, question({ number, from: { kind: 'number', number: '+442079460123' } }), secret);
    const usage = await app.store.usage(tenant.id, new Date(0));
    assert.equal(usage.calls, 3);
    assert.equal(usage.rejected, 2);
    assert.equal(usage.limitHits, 2);
  });
});

describe('suspended tenants and test questions', () => {
  test('a suspended tenant turns every call away', async () => {
    const { number, secret, tenant } = await makeTenant(app, { routing: 'callback' });
    await app.store.updateTenant(tenant.id, { suspended: true }, new Date(app.clock.now));
    assert.deepEqual((await ask(app, question({ number }), secret)).body, { action: { action: 'reject', reason: 'declined' } });
  });

  test('the test question is decided the same way and writes nothing', async () => {
    const { number, secret, tenant } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const test_ = question({ number, direction: 'outbound', test: true });
    assert.equal(((await ask(app, test_, secret)).body.action as { action: string }).action, 'connectToNumber');
    assert.equal((await app.store.listCalls(tenant.id, { limit: 5 })).length, 0);
    assert.equal(await app.store.getCall(tenant.id, test_.callId), undefined);
    // It did not take the only slot either.
    assert.equal(((await ask(app, question({ number }), secret)).body.action as { action: string }).action, 'connectToNumber');
  });

  test('a test question to a country outside the list gets a valid reject answer', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback', allowedCountries: ['GB'] });
    const { status, body } = await ask(app, question({ number, direction: 'outbound', test: true }), secret);
    assert.equal(status, 200);
    assert.deepEqual(body, { action: { action: 'reject', reason: 'declined' } });
  });
});

test('a call id that belongs to another tenant answers 409', async () => {
  const a = await makeTenant(app, { name: 'A Dental', routing: 'callback' });
  const b = await makeTenant(app, { name: 'B Fitness', routing: 'callback' });
  const id = newCallId();
  await ask(app, question({ number: a.number, callId: id }), a.secret);
  const { status } = await ask(app, question({ number: b.number, callId: id }), b.secret);
  assert.equal(status, 409);
  assert.notEqual(a.secret, b.secret);
  assert.equal(secretOf(app, a.number), a.secret);
});

describe('at the limit, Sent says which calls are still live', () => {
  const at = (seconds: number) => Date.parse(T0) + seconds * 1000;
  const iso = (seconds: number) => new Date(at(seconds)).toISOString();

  test('below the limit Sent is never asked', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 3 });
    await ask(app, question({ number }), secret);
    await ask(app, question({ number }), secret);
    assert.equal(app.sent.ofOp('listCalls').length, 0);
  });

  test('a call Sent lists as ended is settled, and the next call is admitted instead of turned away as busy', async () => {
    const { number, secret, tenant } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    await ask(app, first, secret);
    app.sent.calls.push(sentRecord(number, first.callId, 'completed', iso(164)));
    app.clock.now = at(170);
    assert.equal(actionOf(await ask(app, question({ number }), secret)), 'connectToNumber');
    assert.equal((await app.store.getCall(tenant.id, first.callId))?.status, 'completed');
    assert.equal(app.sent.ofOp('listCalls').length, 1);
  });

  test('a call whose record has an end time is ended even when its status still reads initiated', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    await ask(app, first, secret);
    app.sent.calls.push(sentRecord(number, first.callId, 'initiated', iso(20)));
    app.clock.now = at(30);
    assert.equal(actionOf(await ask(app, question({ number }), secret)), 'connectToNumber');
  });

  test('a call Sent still lists as live keeps its slot', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    await ask(app, first, secret);
    app.sent.calls.push(sentRecord(number, first.callId, 'answered', null));
    app.clock.now = at(300);
    assert.equal(actionOf(await ask(app, question({ number }), secret)), 'reject');
    assert.equal(app.sent.ofOp('listCalls').length, 1);
  });

  test('a read that fails keeps the call counted, so the new call is turned away', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    await ask(app, first, secret);
    app.sent.calls.push(sentRecord(number, first.callId, 'completed', iso(10)));
    app.sent.failNext('listCalls');
    assert.equal(actionOf(await ask(app, question({ number }), secret)), 'reject');
  });

  test('a read that overruns its budget is given up on, inside the time Sent waits for the answer', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    await ask(app, first, secret);
    app.sent.calls.push(sentRecord(number, first.callId, 'completed', iso(10)));
    app.sent.listDelayMs = 2500;
    const started = Date.now();
    assert.equal(actionOf(await ask(app, question({ number }), secret)), 'reject');
    assert.ok(Date.now() - started < 1500, `answered after ${Date.now() - started} ms`);
  });

  test('the time of each decision is recorded with the call, the read at the limit included', async () => {
    const { number, secret, tenant } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    await ask(app, first, secret);
    const admitted = (await app.store.getCall(tenant.id, first.callId))!;
    assert.equal(typeof admitted.decisionMs, 'number', 'an admitted call has a decision time');
    assert.ok(admitted.decisionMs! >= 0 && admitted.decisionMs! < 1500, `decided in ${admitted.decisionMs} ms`);

    app.sent.calls.push(sentRecord(number, first.callId, 'answered', null));
    app.sent.listDelayMs = 300;
    const second = question({ number });
    assert.equal(actionOf(await ask(app, second, secret)), 'reject');
    const rejected = (await app.store.getCall(tenant.id, second.callId))!;
    assert.ok(rejected.decisionMs! >= 290, `a decision that waited for a 300 ms read took ${rejected.decisionMs} ms`);
    assert.ok(rejected.decisionMs! < 1500, `decided in ${rejected.decisionMs} ms`);
  });

  test('a read inside its budget keeps the whole decision under the 1.5 seconds Sent allows less a margin, and a read over it is abandoned at 800 ms', async () => {
    const { number, secret, tenant } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    await ask(app, first, secret);
    app.sent.calls.push(sentRecord(number, first.callId, 'completed', iso(10)));

    app.sent.listDelayMs = 400;
    const inBudget = question({ number });
    assert.equal(actionOf(await ask(app, inBudget, secret)), 'connectToNumber', 'a 400 ms read still finds the ended call');
    const fast = (await app.store.getCall(tenant.id, inBudget.callId))!;
    assert.ok(fast.decisionMs! >= 390 && fast.decisionMs! < 800 + 300, `decided in ${fast.decisionMs} ms`);

    app.sent.calls.push(sentRecord(number, inBudget.callId, 'answered', null));
    app.sent.listDelayMs = 3000;
    const over = question({ number });
    assert.equal(actionOf(await ask(app, over, secret)), 'reject', 'the read is abandoned, so the call counted as live stands');
    const slow = (await app.store.getCall(tenant.id, over.callId))!;
    assert.ok(slow.decisionMs! >= 750, `abandoned after ${slow.decisionMs} ms`);
    assert.ok(slow.decisionMs! < 1500, `abandoned after ${slow.decisionMs} ms`);
  });

  test('a repeated question keeps the first decision time', async () => {
    const { number, secret, tenant } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    await ask(app, first, secret);
    const before = (await app.store.getCall(tenant.id, first.callId))!.decisionMs;
    await ask(app, first, secret);
    assert.equal((await app.store.getCall(tenant.id, first.callId))!.decisionMs, before);
  });

  test('a test question and a call that came by webhook alone have no decision time', async () => {
    const { number, secret, tenant } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    await ask(app, question({ number, test: true }), secret);
    assert.equal((await app.store.listCalls(tenant.id, { limit: 5 })).length, 0);
    const id = newCallId();
    await deliver(app, callEvent({ accountId: tenant.profileId!, event: 'call.initiated', callId: id, number }));
    assert.equal((await app.store.getCall(tenant.id, id))!.decisionMs, null);
  });

  test('a call that is not in a list that reaches back to it is closed, but only once it is older than the lag', async () => {
    const { number, secret, tenant } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    await ask(app, first, secret);
    app.clock.now = at(30);
    assert.equal(actionOf(await ask(app, question({ number }), secret)), 'reject', 'too young: Sent may not list it yet');
    app.clock.now = at(600);
    assert.equal(actionOf(await ask(app, question({ number }), secret)), 'connectToNumber');
    const closed = (await app.store.getCall(tenant.id, first.callId))!;
    assert.equal(closed.status, 'failed');
    assert.equal(closed.failureReason, 'lost_track');
  });

  test('a list that stops before the call is not evidence that the call is gone', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    await ask(app, first, secret);
    for (let i = 0; i < 50; i++) app.sent.calls.push(sentRecord(number, `call_newer_${i}`, 'completed', iso(500 + i), iso(400 + i)));
    app.clock.now = at(600);
    assert.equal(actionOf(await ask(app, question({ number }), secret)), 'reject');
  });

  test('a read made inside a question writes only the calls this app holds as live, not the history Sent lists', async () => {
    const { number, secret, tenant } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    await ask(app, first, secret);
    for (let i = 0; i < 10; i++) app.sent.calls.push(sentRecord(number, `call_history_${i}`, 'completed', iso(50 + i), iso(40 + i)));
    app.sent.calls.push(sentRecord(number, first.callId, 'completed', iso(100)));
    app.clock.now = at(120);
    assert.equal(actionOf(await ask(app, question({ number }), secret)), 'connectToNumber');
    assert.equal(await app.store.getCall(tenant.id, 'call_history_0'), undefined);
    assert.equal((await app.store.getCall(tenant.id, first.callId))?.status, 'completed');
  });

  test('the answer of one read is used for a few seconds, then Sent is asked again', async () => {
    const cached = await createTestApp({}, { cacheMs: 3000 });
    try {
      const { number, secret } = await makeTenant(cached, { routing: 'callback', maxConcurrentCalls: 1 });
      const first = question({ number });
      await ask(cached, first, secret);
      cached.sent.calls.push(sentRecord(number, first.callId, 'answered', null));
      cached.clock.now = at(300);
      await ask(cached, question({ number }), secret);
      cached.clock.now = at(302);
      await ask(cached, question({ number }), secret);
      assert.equal(cached.sent.ofOp('listCalls').length, 1);
      cached.clock.now = at(305);
      await ask(cached, question({ number }), secret);
      assert.equal(cached.sent.ofOp('listCalls').length, 2);
    } finally {
      await cached.close();
    }
  });

  test('two questions at the same moment at a limit of one still admit exactly one, with the read in between', async () => {
    const { number, secret } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = question({ number });
    await ask(app, first, secret);
    app.sent.calls.push(sentRecord(number, first.callId, 'completed', iso(100)));
    app.sent.listDelayMs = 50;
    app.clock.now = at(120);
    const answers = await Promise.all(Array.from({ length: 6 }, () => ask(app, question({ number }), secret)));
    const admitted = answers.filter((answer) => actionOf(answer) === 'connectToNumber');
    assert.equal(admitted.length, 1);
    assert.equal(answers.length - admitted.length, 5);
  });
});
