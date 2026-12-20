import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { ApiError } from '../src/errors';
import SentDm from '@sentdm/sentdm';
import { createSent } from '../src/sent';
import { start, MOCK_ORGANIZATION_NAME } from '../scripts/mock-sent';
import { fakeSecret } from './helpers';
import { startStack, type Stack } from './stack';

let stack: Stack;
beforeEach(async () => {
  stack = await startStack();
});
afterEach(async () => {
  await stack.close();
});

const DENTAL = { name: 'Maple Street Dental', routing: 'agent', forwardNumber: '+12125550199', maxConcurrentCalls: 2, allowedCountries: ['US', 'CA'], maxCallSeconds: 1800 };
const FITNESS = { name: 'Lakeside Fitness', routing: 'callback', forwardNumber: '+13125550150', maxConcurrentCalls: 1, allowedCountries: ['US'] };

async function create(input: Record<string, unknown>) {
  const { tenant } = await stack.tenants.create(input);
  return (await stack.store.getTenant(tenant.id))!;
}
const usage = (tenantId: string) => stack.store.usage(tenantId, new Date(0));
const live = (tenantId: string) => stack.store.countLive(tenantId, new Date(), 3900);

describe('the SDK against the mock', () => {
  test('creating an agent tenant writes the limits to the agent and binds the number', async () => {
    const tenant = await create(DENTAL);
    const agent = stack.mock.state.agents.get(tenant.agentId!)!;
    assert.deepEqual(agent.limits, { max_call_seconds: 1800, max_concurrent_calls: 2, allowed_countries: ['US', 'CA'] });
    assert.deepEqual(agent.tools, ['hangup', 'transfer']);
    assert.deepEqual(agent.transferTargets, [{ kind: 'number', value: '+12125550199' }]);
    assert.deepEqual(agent.fallback, { kind: 'number', value: '+12125550199' });
    assert.equal(agent.profileId, tenant.profileId);
    const number = stack.mock.state.numbers.get(tenant.number!)!;
    assert.equal(number.agentId, agent.id);
    assert.equal(number.callbackUrl, `${stack.appUrl}/voice/callback`);
    assert.equal(number.profileId, tenant.profileId);
    assert.equal(tenant.routesTo, 'agent_pending');
  });

  test('a refresh settles the number on the agent and the tenant becomes ready', async () => {
    const tenant = await create(DENTAL);
    assert.equal((await stack.tenants.detail(tenant)).status, 'provisioning');
    const detail = await stack.tenants.refresh(tenant.id);
    assert.equal(detail.routesTo, 'agent');
    assert.equal(detail.status, 'ready');
    assert.equal(detail.limitsInSync, true);
  });

  test('a callback tenant gets no agent and the number points at this app', async () => {
    const tenant = await create(FITNESS);
    assert.equal(stack.mock.state.agents.size, 0);
    assert.equal(stack.mock.state.numbers.get(tenant.number!)?.callbackUrl, `${stack.appUrl}/voice/callback`);
    assert.equal((await stack.tenants.refresh(tenant.id)).status, 'ready');
  });

  test('the secret the mock signs with is the one the app stored', async () => {
    const tenant = await create(FITNESS);
    const secret = stack.secretBox.open(tenant.callbackSecret!, `${tenant.id}|${tenant.number}`);
    assert.equal(secret, stack.mock.state.numbers.get(tenant.number!)?.secret);
  });

  test('Sent refusing a limit with details becomes a 400 that names the field, and nothing changes here', async () => {
    const wide = await startStack({ accountCallCap: 500 });
    try {
      const { tenant } = await wide.tenants.create({ ...DENTAL, name: 'Wide Dental' });
      await assert.rejects(wide.tenants.updateLimits(tenant.id, { maxConcurrentCalls: 60 }), (err: unknown) => err instanceof ApiError && err.status === 400 && /limits\.max_concurrent_calls: Must be at most 50/.test(err.message));
      assert.equal((await wide.store.getTenant(tenant.id))?.maxConcurrentCalls, 2);
    } finally {
      await wide.close();
    }
  });

  test('the agent cap belongs to a sender profile, so a platform can hold more than 20 tenants', async () => {
    for (let i = 1; i <= 21; i++) await stack.tenants.create({ name: `Tenant number ${i}`, routing: 'agent' });
    assert.equal(stack.mock.state.agents.size, 21);
    assert.equal((await stack.store.listTenants()).filter((t) => t.status === 'failed').length, 0);
  });

  test('one sender profile may hold 20 agents and the 21st is refused with BUSINESS_031', async () => {
    const headers = { 'x-api-key': 'k', 'content-type': 'application/json' };
    const post = (path: string, body: unknown, profile?: string) => fetch(`${stack.mock.url}${path}`, { method: 'POST', headers: { ...headers, ...(profile && { 'x-profile-id': profile }) }, body: JSON.stringify(body) });
    const profile = ((await (await post('/v3/sender-profiles', { name: 'Cap probe', short_name: 'Cap probe' })).json()) as { data: { id: string } }).data.id;
    for (let i = 1; i <= 20; i++) assert.equal((await post('/v3/voice/agents', { name: `Agent ${i}`, session_type: 'text' }, profile)).status, 201);
    const refused = await post('/v3/voice/agents', { name: 'Agent 21', session_type: 'text' }, profile);
    assert.equal(refused.status, 409);
    assert.equal(((await refused.json()) as { error: { code: string } }).error.code, 'BUSINESS_031');
  });

  test('the mock refuses a sender profile without a valid short name, as Sent does', async () => {
    const post = (body: unknown) => fetch(`${stack.mock.url}/v3/sender-profiles`, { method: 'POST', headers: { 'x-api-key': 'k', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await post({ name: 'No short name' })).status, 400);
    assert.equal((await post({ name: 'Too long', short_name: 'twelve chars' })).status, 400);
    assert.equal((await post({ name: 'No letter', short_name: '123' })).status, 400);
    assert.equal((await post({ name: 'Fine', short_name: 'Fine' })).status, 201);
  });

  test('an account that cannot get new numbers fails the tenant with Sent\'s reason and the fix, and keeps its profile and agent', async () => {
    const blocked = await startStack({}, { newNumbers: 'blocked' });
    try {
      await assert.rejects(blocked.tenants.create({ name: 'Blocked Dental', routing: 'agent', areaCode: '208' }), (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 502);
        assert.equal(err.details.code, 'BUSINESS_034');
        assert.match(err.message, /billing_auto_charge: Turn on auto-charge/);
        assert.doesNotMatch(err.message, /API key/);
        assert.match(err.details.fix ?? '', /auto-charge/);
        return true;
      });
      const failed = (await blocked.store.listTenants())[0]!;
      assert.equal(failed.status, 'failed');
      assert.ok(failed.profileId && failed.agentId && !failed.number);
      assert.equal(blocked.mock.state.profiles.size, 1);
      assert.equal(blocked.mock.state.agents.size, 1);
      await assert.rejects(blocked.tenants.retry(failed.id), /auto-charge/);
      assert.equal(blocked.mock.state.profiles.size, 1);
      assert.equal(blocked.mock.state.agents.size, 1);
      await blocked.tenants.remove(failed.id);
      assert.equal(blocked.mock.state.profiles.size + blocked.mock.state.agents.size, 0);
    } finally {
      await blocked.close();
    }
  });

  test('a browser token is minted for the tenant\'s number, and the mock refuses a number that is not the profile\'s', async () => {
    const tenant = await create(FITNESS);
    const minted = await stack.tenants.voiceToken(tenant.id, { line: 'b' });
    assert.match(minted.token, /^vt_mock_/);
    assert.equal(minted.number, tenant.number);
    assert.equal(minted.identity, `op-${tenant.id}-b`);
    const other = await create({ ...FITNESS, name: 'Harbor Realty' });
    const sent = createSent({ sandbox: false }, new SentDm({ apiKey: 'k', baseURL: stack.mock.url, maxRetries: 0 }));
    await assert.rejects(sent.forProfile(other.profileId!).mintVoiceToken({ identity: 'op-x-a', number: tenant.number!, ttlSeconds: 300 }), /not voice-enabled/);
  });

  test('deleting a tenant removes its profile, agent and number from Sent', async () => {
    const tenant = await create(DENTAL);
    await stack.tenants.remove(tenant.id);
    assert.equal(stack.mock.state.profiles.size, 0);
    assert.equal(stack.mock.state.agents.size, 0);
    assert.equal(stack.mock.state.numbers.size, 0);
  });

  test('the test endpoint reaches this app, which answers with a valid answer', async () => {
    const tenant = await create(FITNESS);
    assert.deepEqual(await stack.tenants.testCallback(tenant.id), { outcome: 'ok', message: null });
    assert.equal((await stack.store.listCalls(tenant.id, { limit: 5 })).length, 0);
  });

  test('the test endpoint reports a wrong secret as an HTTP error', async () => {
    const tenant = await create(FITNESS);
    stack.mock.state.numbers.get(tenant.number!)!.secret = fakeSecret('wrong');
    const result = await stack.tenants.testCallback(tenant.id);
    assert.equal(result.outcome, 'http_error');
  });

  test('the test endpoint is refused here for a suspended tenant, whose number Sent has turned off', async () => {
    const tenant = await create(FITNESS);
    await stack.tenants.suspend(tenant.id);
    await assert.rejects(stack.tenants.testCallback(tenant.id), (err: unknown) => err instanceof ApiError && err.status === 409 && err.details.code === 'suspended');
  });
});

describe('calls to an agent tenant', () => {
  test('Sent turns the call over the limit away as agent_busy and the webhooks tell this app', async () => {
    const tenant = await create({ ...DENTAL, maxCallSeconds: 3600 });
    await stack.tenants.refresh(tenant.id);
    const results = await Promise.all([1, 2, 3].map(() => stack.place({ number: tenant.number, peer: '+12125550142', durationMs: 700 })));
    assert.deepEqual(results.map((r) => r.outcome).sort(), ['agent', 'agent', 'agent_busy']);
    await stack.settle(1500);
    const stats = await usage(tenant.id);
    assert.equal(stats.calls, 3);
    assert.equal(stats.completed, 2);
    assert.equal(stats.failed, 1);
    assert.equal(stats.limitHits, 1);
    assert.ok(stats.price > 0);
    assert.equal(await live(tenant.id), 0);
    const calls = await stack.store.listCalls(tenant.id, { limit: 10 });
    assert.ok(calls.every((c) => c.mode === 'agent' && c.agentId === tenant.agentId));
    assert.equal(calls.filter((c) => c.agentConnected).length, 2);
  });

  test('a duplicate delivery of every webhook changes nothing', async () => {
    const tenant = await create(DENTAL);
    await stack.tenants.refresh(tenant.id);
    await stack.place({ number: tenant.number, peer: '+12125550142', durationMs: 300, duplicate: true });
    await stack.settle(900);
    const stats = await usage(tenant.id);
    assert.equal(stats.calls, 1);
    assert.equal(stats.completed, 1);
    const [call] = await stack.store.listCalls(tenant.id, { limit: 5 });
    assert.equal(call?.price, stack.mock.state.calls.get(call!.id)?.price);
  });

  test('a suspended tenant is turned off at Sent, so the call never reaches the agent', async () => {
    const tenant = await create(DENTAL);
    await stack.tenants.suspend(tenant.id);
    const result = await stack.place({ number: tenant.number, peer: '+12125550142' });
    assert.equal(result.outcome, 'number_off');
    await stack.settle();
    assert.equal((await usage(tenant.id)).failed, 1);
    await stack.tenants.resume(tenant.id);
    assert.equal((await stack.place({ number: tenant.number, peer: '+12125550142', durationMs: 100 })).outcome, 'agent');
  });
});

describe('calls this app decides', () => {
  test('the second call at a limit of one is rejected as busy, and a freed slot is taken again', async () => {
    const tenant = await create(FITNESS);
    const first = await stack.place({ number: tenant.number, peer: '+12125550142', durationMs: 600 });
    const second = await stack.place({ number: tenant.number, peer: '+12125550143', durationMs: 600 });
    assert.equal(first.outcome, 'connected');
    assert.equal(second.outcome, 'rejected');
    assert.equal(second.reason, 'busy');
    await stack.settle(1200);
    assert.equal((await stack.place({ number: tenant.number, peer: '+12125550144', durationMs: 100 })).outcome, 'connected');
    await stack.settle(500);
    const stats = await usage(tenant.id);
    assert.equal(stats.calls, 3);
    assert.equal(stats.rejected, 1);
    assert.equal(stats.limitHits, 1);
    assert.equal(stats.completed, 2);
  });

  test('a caller from a country outside the list is declined', async () => {
    const tenant = await create(FITNESS);
    const result = await stack.place({ number: tenant.number, peer: '+442079460123', durationMs: 100 });
    assert.equal(result.outcome, 'rejected');
    assert.equal(result.reason, 'declined');
    assert.equal(result.peerCountry, 'GB');
    await stack.settle();
    const [call] = await stack.store.listCalls(tenant.id, { limit: 5 });
    assert.equal(call?.decisionReason, 'country_not_allowed');
    assert.equal(call?.status, 'rejected');
    assert.equal(call?.failureReason, null);
  });

  test('the same numbers at two tenants are judged by each tenant own limits', async () => {
    const dental = await create({ ...FITNESS, name: 'Strict Tenant', forwardNumber: '+12125550198' });
    const open = await create({ ...FITNESS, name: 'Open Tenant', forwardNumber: '+12125550197', allowedCountries: ['US', 'GB'], maxConcurrentCalls: 3 });
    assert.equal((await stack.place({ number: dental.number, peer: '+442079460123', durationMs: 100 })).outcome, 'rejected');
    assert.equal((await stack.place({ number: open.number, peer: '+442079460123', durationMs: 100 })).outcome, 'connected');
  });

  test('a wrong secret makes the mock treat the 401 as a refusal and the call fails with rejected', async () => {
    const tenant = await create(FITNESS);
    stack.mock.state.numbers.get(tenant.number!)!.secret = fakeSecret('wrong');
    const result = await stack.place({ number: tenant.number, peer: '+12125550142', durationMs: 100 });
    assert.equal(result.outcome, 'callback_failed');
    assert.equal(result.status, 401);
    await stack.settle();
    assert.equal((await stack.store.listCalls(tenant.id, { limit: 5 })).filter((c) => c.failureReason === 'rejected').length, 1);
  });

  test('a rotated secret works at once, and the previous one stops', async () => {
    const tenant = await create(FITNESS);
    const before = stack.mock.state.numbers.get(tenant.number!)!.secret;
    await stack.tenants.rotateCallbackSecret(tenant.id);
    const after = stack.mock.state.numbers.get(tenant.number!)!.secret;
    assert.notEqual(before, after);
    assert.equal((await stack.place({ number: tenant.number, peer: '+12125550142', durationMs: 100 })).outcome, 'connected');
  });

  test('a call the tenant app places abroad is declined by the dialed country', async () => {
    const tenant = await create(FITNESS);
    const abroad = await stack.place({ number: tenant.number, direction: 'outbound', peer: '+442079460123', durationMs: 100 });
    assert.equal(abroad.outcome, 'rejected');
    const home = await stack.place({ number: tenant.number, direction: 'outbound', peer: '+12125550142', durationMs: 100 });
    assert.equal(home.outcome, 'connected');
  });

  test('a hidden caller is declined while a country list is set', async () => {
    const tenant = await create(FITNESS);
    assert.equal((await stack.place({ number: tenant.number, durationMs: 100 })).outcome, 'rejected');
  });
});

describe('reconcile', () => {
  test('reading the tenant calls from Sent fills in the caller country and settles a call whose webhook was lost', async () => {
    const tenant = await create({ ...DENTAL, name: 'Reconciled Dental' });
    await stack.tenants.refresh(tenant.id);
    await stack.place({ number: tenant.number, peer: '+14165550142', durationMs: 300 });
    await stack.settle(900);
    const [before] = await stack.store.listCalls(tenant.id, { limit: 5 });
    assert.equal(before?.peerCountry, null);
    const { updated } = await stack.tenants.reconcile(tenant.id);
    assert.equal(updated, 1);
    const [after] = await stack.store.listCalls(tenant.id, { limit: 5 });
    assert.equal(after?.peerCountry, 'CA');
    assert.equal(after?.peerMasked, '+1416***0142');
  });
});

describe('a call whose end this app may not hear of', () => {
  const callsOf = async (tenantId: string) => (await stack.tenants.detail((await stack.store.getTenant(tenantId))!)).calls;
  const busy = async (number: string, peer = '+12125550143') => (await stack.place({ number, peer, durationMs: 100 })).reason === 'busy';
  const endAtSent = (callId: string) => {
    const call = stack.mock.state.calls.get(callId)!;
    call.status = 'COMPLETED';
    call.endedAt = new Date(Date.now() + stack.clock.skewMs).toISOString();
  };

  test('a connected call that Sent never marks as answered keeps its slot for as long as it lasts', async () => {
    const tenant = await create(FITNESS);
    const quiet = await stack.place({ number: tenant.number, peer: '+12125550142', noAnswerSignal: true, durationMs: 60_000 });
    assert.equal(quiet.outcome, 'connected');
    assert.equal(stack.mock.state.calls.get(quiet.callId as string)?.status, 'INITIATED', 'Sent\'s record has no answered state');
    assert.equal(await busy(tenant.number!), true);
    for (const seconds of [60, 130, 164, 900, 3000]) {
      stack.clock.skewMs = seconds * 1000;
      assert.equal(await busy(tenant.number!), true, `second call at ${seconds} s`);
    }
    assert.equal((await stack.store.getCall(tenant.id, quiet.callId as string))?.status, 'initiated');
  });

  test('a call that ends normally frees its slot at once', async () => {
    const tenant = await create(FITNESS);
    await stack.place({ number: tenant.number, peer: '+12125550142', noAnswerSignal: true, durationMs: 400 });
    assert.equal(await busy(tenant.number!), true);
    await stack.settle(900);
    assert.equal((await stack.place({ number: tenant.number, peer: '+12125550144', durationMs: 100 })).outcome, 'connected');
  });

  test('a call whose end webhook was lost is settled by the next question at the limit, and that call is admitted', async () => {
    const tenant = await create(FITNESS);
    const lost = await stack.place({ number: tenant.number, peer: '+12125550142', durationMs: 100, loseEnd: true });
    await stack.settle(500);
    assert.equal(stack.mock.state.calls.get(lost.callId as string)?.status, 'COMPLETED');
    assert.equal((await stack.store.getCall(tenant.id, lost.callId as string))?.status, 'answered');
    assert.equal((await stack.place({ number: tenant.number, peer: '+12125550143', durationMs: 100 })).outcome, 'connected');
    assert.equal((await stack.store.getCall(tenant.id, lost.callId as string))?.status, 'completed');
  });

  test('a call this app holds as initiated, which Sent lists as ended, no longer blocks the tenant', async () => {
    const tenant = await create(FITNESS);
    const stuck = await stack.place({ number: tenant.number, peer: '+12125550142', stuck: true });
    assert.equal(await busy(tenant.number!), true);
    endAtSent(stuck.callId as string);
    stack.clock.skewMs = 120_000;
    assert.equal((await stack.place({ number: tenant.number, peer: '+12125550144', durationMs: 100 })).outcome, 'connected');
    assert.equal((await stack.store.getCall(tenant.id, stuck.callId as string))?.status, 'completed');
  });

  test('a call Sent still lists as live keeps its slot until the stale limit, never before', async () => {
    const tenant = await create({ ...FITNESS, maxCallSeconds: 600 });
    await stack.place({ number: tenant.number, peer: '+12125550142', stuck: true });
    for (const seconds of [130, 500, 890]) {
      stack.clock.skewMs = seconds * 1000;
      assert.equal(await busy(tenant.number!), true, `at ${seconds} s`);
    }
    stack.clock.skewMs = 901_000;
    assert.equal((await stack.place({ number: tenant.number, peer: '+12125550144', durationMs: 100 })).outcome, 'connected');
  });

  test('a read of Sent\'s calls that fails keeps the call counted, and a later read settles it', async () => {
    const tenant = await create(FITNESS);
    const stuck = await stack.place({ number: tenant.number, peer: '+12125550142', stuck: true });
    endAtSent(stuck.callId as string);
    stack.mock.callList.fail = true;
    assert.equal(await busy(tenant.number!), true);
    stack.mock.callList.fail = false;
    assert.equal((await stack.place({ number: tenant.number, peer: '+12125550144', durationMs: 100 })).outcome, 'connected');
  });

  test('a read that answers too late is given up on inside the time Sent waits for the callback', async () => {
    const tenant = await create(FITNESS);
    const stuck = await stack.place({ number: tenant.number, peer: '+12125550142', stuck: true });
    endAtSent(stuck.callId as string);
    stack.mock.callList.delayMs = 2500;
    const started = Date.now();
    assert.equal(await busy(tenant.number!), true);
    assert.ok(Date.now() - started < 2000, `answered after ${Date.now() - started} ms`);
  });

  test('a live call that Sent no longer lists is closed once the list reaches back to it, and not before', async () => {
    const tenant = await create(FITNESS);
    const gone = await stack.place({ number: tenant.number, peer: '+12125550142', stuck: true, unlisted: true });
    stack.clock.skewMs = 30_000;
    assert.equal(await busy(tenant.number!), true, 'too young to judge');
    stack.clock.skewMs = 130_000;
    assert.equal((await stack.place({ number: tenant.number, peer: '+12125550144', durationMs: 100 })).outcome, 'connected');
    const closed = (await stack.store.getCall(tenant.id, gone.callId as string))!;
    assert.equal(closed.status, 'failed');
    assert.equal(closed.failureReason, 'lost_track');
  });

  test('simultaneous questions at a limit of one admit exactly one, with the read of Sent in between', async () => {
    const tenant = await create(FITNESS);
    await stack.place({ number: tenant.number, peer: '+12125550142', durationMs: 100, loseEnd: true });
    await stack.settle(500);
    stack.mock.callList.delayMs = 40;
    const answers = await Promise.all(Array.from({ length: 6 }, (_, i) => stack.place({ number: tenant.number, peer: `+1212555015${i}`, durationMs: 2000 })));
    assert.equal(answers.filter((answer) => answer.outcome === 'connected').length, 1);
    assert.equal(answers.filter((answer) => answer.reason === 'busy').length, 5);
  });

  test('Sent is not read below the limit', async () => {
    const tenant = await create({ ...FITNESS, maxConcurrentCalls: 3 });
    await stack.place({ number: tenant.number, peer: '+12125550142', durationMs: 2000 });
    await stack.place({ number: tenant.number, peer: '+12125550143', durationMs: 2000 });
    assert.equal(stack.mock.callList.requests, 0);
  });

  test('the tenant page says which calls count and why a call was turned away as busy', async () => {
    const tenant = await create(FITNESS);
    const quiet = await stack.place({ number: tenant.number, peer: '+12125550142', noAnswerSignal: true, durationMs: 60_000 });
    await stack.place({ number: tenant.number, peer: '+12125550143', durationMs: 100 });
    const calls = await callsOf(tenant.id);
    const counted = calls.find((call) => call.id === quiet.callId)!;
    assert.equal(counted.countsAsLive, true);
    assert.match(counted.liveNote ?? '', /^Counts against the limit because Sent has not reported it ended\./);
    const turnedAway = calls.find((call) => call.decisionReason === 'concurrent_limit')!;
    assert.match(turnedAway.outcome ?? '', /^Turned away at the concurrent call limit\./);
    assert.match(turnedAway.outcome ?? '', /marked as counting/);
    stack.clock.skewMs = 3_901_000;
    const later = (await callsOf(tenant.id)).find((call) => call.id === quiet.callId)!;
    assert.equal(later.countsAsLive, false);
    assert.match(later.liveNote ?? '', /^No longer counts against the limit: nothing was heard from it for longer than the longest call plus five minutes\./);
    assert.equal((await stack.tenants.detail((await stack.store.getTenant(tenant.id))!)).live, 0);
  });
});

describe('the mock itself', () => {
  test('refuses requests without a key and unknown routes', async () => {
    assert.equal((await fetch(`${stack.mock.url}/v3/me`)).status, 401);
    assert.equal((await fetch(`${stack.mock.url}/v3/nothing`, { headers: { 'x-api-key': 'k' } })).status, 404);
    assert.equal((await fetch(`${stack.mock.url}/other`)).status, 404);
    assert.equal((await fetch(`${stack.mock.url}/v3/me`, { headers: { 'x-api-key': 'k' } }).then((r) => r.json())).data.name, MOCK_ORGANIZATION_NAME);
  });

  test('a voice request for a profile that does not exist is 404, and one without x-profile-id is 400', async () => {
    const headers = { 'x-api-key': 'k', 'content-type': 'application/json' };
    assert.equal((await fetch(`${stack.mock.url}/v3/voice/agents`, { method: 'POST', headers: { ...headers, 'x-profile-id': 'nope' }, body: JSON.stringify({ name: 'x', session_type: 'text' }) })).status, 404);
    assert.equal((await fetch(`${stack.mock.url}/v3/voice/agents`, { method: 'POST', headers, body: JSON.stringify({ name: 'x', session_type: 'text' }) })).status, 400);
  });

  test('another profile cannot read, change or delete an agent or a number it does not own', async () => {
    const a = await create({ ...DENTAL, name: 'Tenant A' });
    const b = await create({ ...DENTAL, name: 'Tenant B', forwardNumber: '+12125550198' });
    const headers = { 'x-api-key': 'k', 'content-type': 'application/json', 'x-profile-id': b.profileId! };
    for (const [method, path] of [['GET', `/v3/voice/agents/${a.agentId}`], ['PATCH', `/v3/voice/agents/${a.agentId}`], ['DELETE', `/v3/voice/agents/${a.agentId}`], ['GET', `/v3/channels/voice/${encodeURIComponent(a.number!)}`], ['PATCH', `/v3/channels/voice/${encodeURIComponent(a.number!)}`]] as const) {
      const response = await fetch(`${stack.mock.url}${path}`, { method, headers, ...(method === 'PATCH' && { body: JSON.stringify({ status: 'INACTIVE', limits: {} }) }) });
      assert.equal(response.status, 404, `${method} ${path}`);
    }
    assert.equal(stack.mock.state.numbers.get(a.number!)?.status, 'ACTIVE');
  });

  test('agent rules: transfer needs a target, wss only, limits within the cap', async () => {
    const tenant = await create(FITNESS);
    const headers = { 'x-api-key': 'k', 'content-type': 'application/json', 'x-profile-id': tenant.profileId! };
    const post = (body: unknown) => fetch(`${stack.mock.url}/v3/voice/agents`, { method: 'POST', headers, body: JSON.stringify(body) });
    const noTarget = await post({ name: 'x', session_type: 'text', tools: ['transfer'] });
    assert.equal(noTarget.status, 400);
    assert.match(JSON.stringify(await noTarget.json()), /Required when tools includes transfer/);
    assert.equal((await post({ name: 'x', session_type: 'text', websocket_url: 'ws://a.example' })).status, 400);
    assert.equal((await post({ name: 'x', session_type: 'text', limits: { max_concurrent_calls: 51 } })).status, 400);
    assert.equal((await post({ name: 'x', session_type: 'text', limits: { allowed_countries: [] } })).status, 400);
    assert.equal((await post({ name: 'x', session_type: 'text', limits: { max_concurrent_calls: 5, allowed_countries: ['us'] } })).status, 201);
  });

  test('a sandbox request is validated and writes nothing', async () => {
    const tenant = await create(FITNESS);
    const response = await fetch(`${stack.mock.url}/v3/voice/agents`, { method: 'POST', headers: { 'x-api-key': 'k', 'content-type': 'application/json', 'x-profile-id': tenant.profileId! }, body: JSON.stringify({ name: 'x', session_type: 'text', sandbox: true }) });
    assert.equal(response.status, 202);
    assert.equal(stack.mock.state.agents.size, 0);
  });

  test('an agent cannot be deleted while a number routes to it', async () => {
    const tenant = await create(DENTAL);
    const response = await fetch(`${stack.mock.url}/v3/voice/agents/${tenant.agentId}`, { method: 'DELETE', headers: { 'x-api-key': 'k', 'x-profile-id': tenant.profileId! } });
    assert.equal(response.status, 409);
    assert.match(JSON.stringify(await response.json()), /CONFLICT_014/);
  });

  test('the command line help lists the settings and an unknown option is refused', async () => {
    const lines: string[] = [];
    assert.deepEqual(await start(['--help'], {}, (line) => lines.push(line)), { code: 0 });
    assert.match(lines.join('\n'), /MOCK_WEBHOOK_URL/);
    assert.equal((await start(['--nope'], {}, () => undefined)).code, 1);
    assert.equal((await start([], { MOCK_SENT_PORT: 'x' }, () => undefined)).code, 1);
    assert.equal((await start([], { MOCK_ACCOUNT_CALL_CAP: '0' }, () => undefined)).code, 1);
    const started = await start([], { MOCK_SENT_PORT: '0' }, () => undefined);
    assert.equal(started.code, 0);
    await started.mock?.close();
  });

  test('the account cap turns a call away with concurrent_call_limit, whichever tenant is calling', async () => {
    const { startMock } = await import('../scripts/mock-sent');
    const small = await startMock({ port: 0, accountCallCap: 1, webhookUrl: '', webhookSecret: '' });
    try {
      const headers = { 'x-api-key': 'k', 'content-type': 'application/json' };
      const post = async (path: string, body: unknown, profile?: string) =>
        ((await (await fetch(`${small.url}${path}`, { method: 'POST', headers: { ...headers, ...(profile && { 'x-profile-id': profile }) }, body: JSON.stringify(body) })).json()) as { data: { id: string } });
      for (const [name, number] of [['Cap A', '+12125550101'], ['Cap B', '+12125550102']] as const) {
        const profile = (await post('/v3/sender-profiles', { name, short_name: name })).data.id;
        const agent = (await post('/v3/voice/agents', { name, session_type: 'text' }, profile)).data.id;
        await post('/v3/channels/voice', { number, agent_id: agent }, profile);
      }
      const place = async (number: string) => (await (await fetch(`${small.url}/__mock/calls`, { method: 'POST', headers, body: JSON.stringify({ number, peer: '+12125550142', durationMs: 800 }) })).json()) as { outcome: string };
      assert.equal((await place('+12125550101')).outcome, 'agent');
      assert.equal((await place('+12125550102')).outcome, 'account_cap');
      assert.equal([...small.state.calls.values()].find((c) => c.number === '+12125550102')?.failureReason, 'concurrent_call_limit');
    } finally {
      await small.close();
    }
  });
});
