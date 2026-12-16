import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, test } from 'node:test';
import SentDm from '@sentdm/sentdm';
import { isVoiceLine, partnerLine, VOICE_LINES, voiceIdentity } from '../lib/client/voice';
import { ApiError } from '../src/errors';
import { apiRequest, ask, callEvent, createTestApp, deliver, makeTenant, operatorCookie, question, type TestApp } from './helpers';

// Browser calling: the token the operator's browser registers with, and how the callback decides the calls a browser line places.

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp();
});
afterEach(async () => {
  await app.close();
});

// Sent allows letters, digits, `-` and `_` in an identity, up to 200 characters.
const SENT_IDENTITY = /^[A-Za-z0-9_-]{1,200}$/;

describe('browser lines', () => {
  test('an identity is made from the tenant and the line, and is one Sent accepts', () => {
    const tenantId = '11111111-2222-4333-8444-555555555555';
    const identities = VOICE_LINES.map((line) => voiceIdentity(tenantId, line));
    assert.equal(new Set(identities).size, VOICE_LINES.length);
    for (const identity of identities) assert.match(identity, SENT_IDENTITY);
    assert.equal(voiceIdentity(tenantId, 'a'), 'op-11111111-2222-4333-8444-555555555555-a');
    assert.notEqual(voiceIdentity('tenant-1', 'a'), voiceIdentity('tenant-2', 'a'));
  });

  test('lines come in pairs that call each other', () => {
    for (const line of VOICE_LINES) {
      assert.notEqual(partnerLine(line), line);
      assert.equal(partnerLine(partnerLine(line)), line);
    }
    assert.deepEqual(['a', 'b', 'c', 'd'].map((line) => isVoiceLine(line)), [true, true, true, true]);
    assert.deepEqual(['e', 'A', '', 'ab', undefined, null, 1].map((line) => isVoiceLine(line)), [false, false, false, false, false, false, false]);
  });

  test('the service worker the page registers is the one the SDK ships', () => {
    assert.equal(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), readFileSync(new URL('../node_modules/@sentdm/voice-client/sw.js', import.meta.url), 'utf8'));
  });
});

describe('minting a token', () => {
  test('the token is for the tenant\'s own number and its own identity, asked for with the tenant\'s profile', async () => {
    const { tenant, number, profileId } = await makeTenant(app, { routing: 'callback' });
    const minted = await app.tenants.voiceToken(tenant.id, { line: 'b' });
    assert.equal(minted.identity, voiceIdentity(tenant.id, 'b'));
    assert.equal(minted.number, number);
    const [request] = app.sent.ofOp('mintVoiceToken');
    assert.equal(request?.profileId, profileId);
    assert.deepEqual(request?.args, { identity: voiceIdentity(tenant.id, 'b'), number, ttlSeconds: 300 });
  });

  test('the line defaults to a, and anything but a line is a 400', async () => {
    const { tenant } = await makeTenant(app, { routing: 'callback' });
    assert.equal((await app.tenants.voiceToken(tenant.id, {})).identity, voiceIdentity(tenant.id, 'a'));
    for (const line of ['e', 'B', 7, null, ['a']]) {
      await assert.rejects(app.tenants.voiceToken(tenant.id, { line }), (err: unknown) => err instanceof ApiError && err.status === 400 && err.details.code === 'invalid_line', JSON.stringify(line));
    }
    assert.equal(app.sent.ofOp('mintVoiceToken').length, 1);
  });

  test('a tenant without a number, a suspended tenant and an unknown tenant get no token', async () => {
    const blocked = await createTestApp();
    try {
      blocked.sent.failNext('addVoiceNumber');
      await assert.rejects(blocked.tenants.create({ name: 'No Number Dental', routing: 'callback', forwardNumber: '+12125550199' }));
      const failed = (await blocked.store.listTenants())[0]!;
      await assert.rejects(blocked.tenants.voiceToken(failed.id, {}), (err: unknown) => err instanceof ApiError && err.status === 409 && err.details.code === 'no_number');
      assert.equal(blocked.sent.ofOp('mintVoiceToken').length, 0);
    } finally {
      await blocked.close();
    }
    const { tenant } = await makeTenant(app, { routing: 'callback' });
    await app.tenants.suspend(tenant.id);
    await assert.rejects(app.tenants.voiceToken(tenant.id, {}), (err: unknown) => err instanceof ApiError && err.status === 409 && err.details.code === 'suspended');
    await assert.rejects(app.tenants.voiceToken('nobody', {}), (err: unknown) => err instanceof ApiError && err.status === 404);
    assert.equal(app.sent.ofOp('mintVoiceToken').length, 0);
  });

  test('a refusal from Sent keeps its reason', async () => {
    const { tenant } = await makeTenant(app, { routing: 'callback' });
    app.sent.failNext('mintVoiceToken', new SentDm.BadRequestError(400, { error: { code: 'BUSINESS_024', message: 'Phone number is not voice-enabled for this account' } }, 'x', new Headers()));
    await assert.rejects(app.tenants.voiceToken(tenant.id, {}), (err: unknown) => err instanceof ApiError && err.status === 400 && /not voice-enabled/.test(err.message));
  });
});

describe('the token route', () => {
  const post = async (cookie: string | undefined, path: string, body: unknown = {}, headers: Record<string, string> = {}) =>
    app.api(apiRequest(path, { method: 'POST', body, ...(cookie && { cookie }), headers }));

  test('it answers 401 without an operator session and never mints', async () => {
    const { tenant } = await makeTenant(app, { routing: 'callback' });
    const response = await post(undefined, `/api/operator/tenants/${tenant.id}/voice-token`);
    assert.equal(response.status, 401);
    assert.equal(app.sent.ofOp('mintVoiceToken').length, 0);
  });

  test('it returns the token as text, with the identity and the number in headers, and caches nothing', async () => {
    const { tenant, number } = await makeTenant(app, { routing: 'callback' });
    const cookie = await operatorCookie(app);
    const response = await post(cookie, `/api/operator/tenants/${tenant.id}/voice-token`, { line: 'c' });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/plain/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-voice-identity'), voiceIdentity(tenant.id, 'c'));
    assert.equal(response.headers.get('x-voice-number'), number);
    assert.equal(await response.text(), `vt_fake_${voiceIdentity(tenant.id, 'c')}`);
  });

  test('a request from another site is refused, and so is one that is not JSON', async () => {
    const { tenant } = await makeTenant(app, { routing: 'callback' });
    const cookie = await operatorCookie(app);
    const path = `/api/operator/tenants/${tenant.id}/voice-token`;
    assert.equal((await post(cookie, path, {}, { origin: 'https://evil.example.com' })).status, 403);
    const plain = await app.api(new Request(`https://voice.example.com${path}`, { method: 'POST', headers: { cookie, 'content-type': 'text/plain' }, body: 'x' }));
    assert.equal(plain.status, 415);
    assert.equal(app.sent.ofOp('mintVoiceToken').length, 0);
  });

  test('a GET is not a way to mint', async () => {
    const { tenant } = await makeTenant(app, { routing: 'callback' });
    const cookie = await operatorCookie(app);
    assert.equal((await app.api(apiRequest(`/api/operator/tenants/${tenant.id}/voice-token`, { cookie }))).status, 404);
  });
});

describe('calls a browser line places', () => {
  const browser = (tenantId: string, line: 'a' | 'b' | 'c' | 'd') => ({ kind: 'user', identity: voiceIdentity(tenantId, line) });

  test('a call to the partner line rings that line, and counts against the limit', async () => {
    const { tenant, number, secret } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const first = await ask(app, question({ number, direction: 'outbound', from: browser(tenant.id, 'a'), to: browser(tenant.id, 'b') }), secret);
    assert.deepEqual(first.body, { action: { action: 'connectToUser', identity: voiceIdentity(tenant.id, 'b') } });
    assert.equal(await app.store.countLive(tenant.id, new Date(app.clock.now), 3900), 1);
    const second = await ask(app, question({ number, direction: 'outbound', from: browser(tenant.id, 'c'), to: browser(tenant.id, 'd') }), secret);
    assert.deepEqual(second.body, { action: { action: 'reject', reason: 'busy' } });
  });

  test('the second pair is admitted when the limit allows two calls, and a call that ends frees its slot', async () => {
    const { tenant, number, secret } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 2 });
    const callA = question({ number, direction: 'outbound', from: browser(tenant.id, 'a'), to: browser(tenant.id, 'b') });
    const callC = question({ number, direction: 'outbound', from: browser(tenant.id, 'c'), to: browser(tenant.id, 'd') });
    assert.equal(((await ask(app, callA, secret)).body.action as { action: string }).action, 'connectToUser');
    assert.equal(((await ask(app, callC, secret)).body.action as { action: string }).action, 'connectToUser');
    const third = question({ number, direction: 'outbound', from: browser(tenant.id, 'a'), to: browser(tenant.id, 'b') });
    assert.deepEqual((await ask(app, third, secret)).body, { action: { action: 'reject', reason: 'busy' } });
    await deliver(app, callEvent({ event: 'call.completed', accountId: tenant.profileId!, callId: callA.callId, number, duration: 19, price: 0.018 }));
    const fourth = question({ number, direction: 'outbound', from: browser(tenant.id, 'a'), to: browser(tenant.id, 'b') });
    assert.equal(((await ask(app, fourth, secret)).body.action as { action: string }).action, 'connectToUser');
  });

  test('a call to a phone in a listed country connects to it, and one outside the list is declined before anything rings', async () => {
    const { tenant, number, secret } = await makeTenant(app, { routing: 'callback', allowedCountries: ['US', 'IN'], maxConcurrentCalls: 1 });
    const india = await ask(app, question({ number, direction: 'outbound', from: browser(tenant.id, 'a'), to: { kind: 'number', number: '+919999900123' } }), secret);
    assert.deepEqual(india.body, { action: { action: 'connectToNumber', number: '+919999900123' } });
    const calls = await app.store.listCalls(tenant.id, { limit: 5 });
    assert.equal(calls[0]?.peerCountry, 'IN');
    const other = await createTestApp();
    try {
      const made = await makeTenant(other, { routing: 'callback', allowedCountries: ['US', 'IN'] });
      const britain = await ask(other, question({ number: made.number, direction: 'outbound', from: browser(made.tenant.id, 'a'), to: { kind: 'number', number: '+442079460123' } }), made.secret);
      assert.deepEqual(britain.body, { action: { action: 'reject', reason: 'declined' } });
      const row = (await other.store.listCalls(made.tenant.id, { limit: 5 }))[0];
      assert.equal(row?.decision, 'rejected');
      assert.equal(row?.decisionReason, 'country_not_allowed');
      assert.equal(await other.store.countLive(made.tenant.id, new Date(other.clock.now), 3900), 0);
    } finally {
      await other.close();
    }
  });

  test('a call from a browser line to the tenant\'s own number goes to the number, and on a callback tenant its inbound leg is a second call', async () => {
    const { tenant, number, secret } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1, forwardNumber: '+12125550188' });
    const out = await ask(app, question({ number, direction: 'outbound', from: browser(tenant.id, 'a'), to: { kind: 'number', number } }), secret);
    assert.deepEqual(out.body, { action: { action: 'connectToNumber', number } });
    const leg = await ask(app, question({ number, direction: 'inbound', from: { kind: 'number', number }, to: { kind: 'number', number } }), secret);
    assert.deepEqual(leg.body, { action: { action: 'reject', reason: 'busy' } });
  });

  test('with room for two, the same call reaches the desk', async () => {
    const { tenant, number, secret } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 2, forwardNumber: '+12125550188' });
    await ask(app, question({ number, direction: 'outbound', from: browser(tenant.id, 'a'), to: { kind: 'number', number } }), secret);
    const leg = await ask(app, question({ number, direction: 'inbound', from: { kind: 'number', number }, to: { kind: 'number', number } }), secret);
    assert.deepEqual(leg.body, { action: { action: 'connectToNumber', number: '+12125550188', dialTimeoutSeconds: 30 } });
  });

  test('a suspended tenant turns a browser call away too', async () => {
    const { tenant, number, secret } = await makeTenant(app, { routing: 'callback' });
    await app.tenants.suspend(tenant.id);
    const response = await ask(app, question({ number, direction: 'outbound', from: browser(tenant.id, 'a'), to: browser(tenant.id, 'b') }), secret);
    assert.deepEqual(response.body, { action: { action: 'reject', reason: 'declined' } });
  });

  test('the same question asked again, as Sent does after a slow answer, is one call', async () => {
    const { tenant, number, secret } = await makeTenant(app, { routing: 'callback', maxConcurrentCalls: 1 });
    const asked = question({ number, direction: 'outbound', from: browser(tenant.id, 'a'), to: browser(tenant.id, 'b') });
    const first = await ask(app, asked, secret);
    const again = await ask(app, asked, secret);
    assert.deepEqual(again.body, first.body);
    assert.equal(await app.store.countLive(tenant.id, new Date(app.clock.now), 3900), 1);
  });
});
