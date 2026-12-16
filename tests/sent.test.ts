import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import type SentDm from '@sentdm/sentdm';
import SentDmClient from '@sentdm/sentdm';
import { explainCallFailure, explainSentError, sentRejection } from '../src/errors';
import { createSent, SANDBOX_PROFILE_PREFIX, shortNameOf, toCallRecord } from '../src/sent';

// The SDK client is replaced by a stub that records the exact parameters of each call, so these tests pin the field names the
// wrapper sends to the names in Sent's voice docs: x-profile-id, agent_id, limits.max_concurrent_calls, limits.allowed_countries.

type Params = Record<string, unknown>;
interface Recorded {
  op: string;
  args: unknown[];
}

function stubClient() {
  const calls: Recorded[] = [];
  const answer = (data: unknown) => Promise.resolve({ data });
  const record = (op: string, data: unknown) => (...args: unknown[]) => {
    calls.push({ op, args });
    return answer(data);
  };
  const agent = { id: 'agent_1', signing_secret: 'whsec_agent', limits: { max_concurrent_calls: 4, allowed_countries: ['US'], max_call_seconds: 1800 } };
  const number = { number: '+12125550100', status: 'ACTIVE', routes_to: 'agent_pending', agent_id: 'agent_1', callback_url: 'https://voice.example.com/voice/callback' };
  async function* pages(items: unknown[]) {
    for (const item of items) yield item;
  }
  const client = {
    senderProfiles: {
      create: (params: Params) => {
        calls.push({ op: 'senderProfiles.create', args: [params] });
        return { withResponse: async () => ({ data: { data: { id: 'profile-1', api_key: 'sk_never_read' } }, response: new Response(null, { status: 201 }) }) };
      },
      delete: record('senderProfiles.delete', null),
    },
    me: { retrieve: record('me.retrieve', { name: 'Northwind' }) },
    webhooks: {
      list: (params: Params) => {
        calls.push({ op: 'webhooks.list', args: [params] });
        return pages([{ id: 'wh_1', endpoint_url: 'https://voice.example.com/webhooks/sent', event_types: ['call'], is_inheritable: true, is_active: true }, { id: 'wh_2' }]);
      },
      create: record('webhooks.create', { id: 'wh_1', signing_secret: 'whsec_hook' }),
    },
    voice: {
      agents: {
        create: record('agents.create', agent),
        update: record('agents.update', agent),
        retrieve: record('agents.retrieve', agent),
        delete: record('agents.delete', null),
      },
      tokens: {
        create: record('tokens.create', { token: 'vt_opaque.signature', identity: 'op-t1-a', number: '+12125550100', expires_at: '2026-12-16T12:05:00+00:00' }),
      },
      calls: {
        list: (params: Params) => {
          calls.push({ op: 'calls.list', args: [params] });
          return pages([
            { id: 'call_1', number: '+12125550100', direction: 'inbound', status: 'COMPLETED', mode: 'agent', agent_id: 'agent_1', from: { kind: 'number', value: '+442079460123' }, duration_seconds: 12, price: 0.5, started_at: '2026-12-15T12:00:00Z', ended_at: '2026-12-15T12:00:12Z' },
            { id: 'call_2', number: '+12125550100', direction: 'outbound', status: 'NO_ANSWER', to: { kind: 'number', value: '+12125550142' }, failure_reason: 'no_answer' },
            { number: 'no id' },
          ]);
        },
      },
    },
    channels: {
      voice: {
        create: record('voice.create', { ...number, callback_secret: 'whsec_number' }),
        retrieve: record('voice.retrieve', number),
        update: record('voice.update', number),
        rotateSecret: record('voice.rotateSecret', { callback_secret: 'whsec_rotated' }),
        test: record('voice.test', { outcome: 'ok', error: null }),
      },
    },
  };
  return { client: client as unknown as SentDm, calls };
}

let stub: ReturnType<typeof stubClient>;
beforeEach(() => {
  stub = stubClient();
});

const limits = { maxConcurrentCalls: 4, allowedCountries: ['US'], maxCallSeconds: 1800 };
const spec = { name: 'Maple Street Dental', greeting: 'Hello', websocketUrl: null, forwardNumber: '+12125550199', limits };
const lastArgs = (op: string) => stub.calls.filter((c) => c.op === op).at(-1)?.args as unknown[];

describe('the voice agent', () => {
  test('create sends the documented field names with the tenant profile', async () => {
    const agent = await createSent({ sandbox: false }, stub.client).forProfile('profile-1').createAgent(spec, 'key-1');
    assert.deepEqual(lastArgs('agents.create')[0], {
      name: 'Maple Street Dental',
      greeting: 'Hello',
      websocket_url: null,
      tools: ['hangup', 'transfer'],
      transfer_targets: [{ kind: 'number', value: '+12125550199' }],
      fallback: { kind: 'number', value: '+12125550199' },
      limits: { max_call_seconds: 1800, max_concurrent_calls: 4, allowed_countries: ['US'] },
      session_type: 'text',
      sandbox: false,
      'Idempotency-Key': 'key-1',
      'x-profile-id': 'profile-1',
    });
    assert.deepEqual(agent, { id: 'agent_1', signingSecret: 'whsec_agent', limits });
  });

  test('a tenant without a desk gets an agent that can only hang up, and no transfer target or fallback', async () => {
    await createSent({ sandbox: false }, stub.client).forProfile('profile-1').createAgent({ ...spec, forwardNumber: null }, 'key-1');
    const body = lastArgs('agents.create')[0] as Params;
    assert.deepEqual(body.tools, ['hangup']);
    assert.equal(body.transfer_targets, null);
    assert.equal(body.fallback, null);
  });

  test('every country allowed is sent as null so Sent clears the list', async () => {
    await createSent({ sandbox: false }, stub.client).forProfile('profile-1').createAgent({ ...spec, limits: { ...limits, allowedCountries: null } }, 'k');
    assert.equal(((lastArgs('agents.create')[0] as Params).limits as Params).allowed_countries, null);
  });

  test('an update that changes limits sends the whole limits object and nothing else', async () => {
    await createSent({ sandbox: false }, stub.client).forProfile('profile-1').updateAgent('agent_1', { limits });
    assert.equal(lastArgs('agents.update')[0], 'agent_1');
    assert.deepEqual(lastArgs('agents.update')[1], {
      limits: { max_call_seconds: 1800, max_concurrent_calls: 4, allowed_countries: ['US'] },
      sandbox: false,
      'x-profile-id': 'profile-1',
    });
  });

  test('an update that clears the desk also drops the transfer tool in the same body', async () => {
    await createSent({ sandbox: false }, stub.client).forProfile('profile-1').updateAgent('agent_1', { forwardNumber: null });
    const body = lastArgs('agents.update')[1] as Params;
    assert.deepEqual(body.tools, ['hangup']);
    assert.equal(body.transfer_targets, null);
    assert.equal(body.fallback, null);
  });

  test('read and delete carry the profile', async () => {
    const api = createSent({ sandbox: false }, stub.client).forProfile('profile-1');
    await api.getAgent('agent_1');
    await api.deleteAgent('agent_1');
    assert.deepEqual(lastArgs('agents.retrieve')[1], { 'x-profile-id': 'profile-1' });
    assert.deepEqual(lastArgs('agents.delete')[1], { sandbox: false, 'x-profile-id': 'profile-1' });
  });
});

describe('the voice number', () => {
  test('a number the tenant holds is sent as number, with the callback and the agent', async () => {
    const added = await createSent({ sandbox: false }, stub.client)
      .forProfile('profile-1')
      .addVoiceNumber({ number: '+12125550100', areaCode: null, callbackUrl: 'https://voice.example.com/voice/callback', agentId: 'agent_1', idempotencyKey: 'n-1' });
    assert.deepEqual(lastArgs('voice.create')[0], {
      number: '+12125550100',
      callback_url: 'https://voice.example.com/voice/callback',
      agent_id: 'agent_1',
      sandbox: false,
      'Idempotency-Key': 'n-1',
      'x-profile-id': 'profile-1',
    });
    assert.equal(added.callbackSecret, 'whsec_number');
    assert.equal(added.routesTo, 'agent_pending');
  });

  test('a new number is asked for with area_code and never with both fields', async () => {
    const api = createSent({ sandbox: false }, stub.client).forProfile('profile-1');
    await api.addVoiceNumber({ number: null, areaCode: '415', callbackUrl: 'https://x.example/voice', agentId: null, idempotencyKey: 'n-2' });
    const withArea = lastArgs('voice.create')[0] as Params;
    assert.equal(withArea.area_code, '415');
    assert.ok(!('number' in withArea));
    assert.ok(!('agent_id' in withArea));
    await api.addVoiceNumber({ number: null, areaCode: null, callbackUrl: 'https://x.example/voice', agentId: null, idempotencyKey: 'n-3' });
    const anywhere = lastArgs('voice.create')[0] as Params;
    assert.ok(!('number' in anywhere) && !('area_code' in anywhere));
  });

  test('an answer without a callback secret is an error, because the number could not be verified later', async () => {
    stub.client.channels.voice.create = (() => Promise.resolve({ data: { number: '+12125550100' } })) as never;
    await assert.rejects(createSent({ sandbox: false }, stub.client).forProfile('profile-1').addVoiceNumber({ number: null, areaCode: null, callbackUrl: 'https://x.example', agentId: null, idempotencyKey: 'k' }), /callback secret/);
  });

  test('updates send status and agent_id, and null unbinds the agent', async () => {
    const api = createSent({ sandbox: false }, stub.client).forProfile('profile-1');
    await api.setVoiceNumber('+12125550100', { status: 'INACTIVE', agentId: null });
    assert.deepEqual(lastArgs('voice.update')[1], { status: 'INACTIVE', agent_id: null, sandbox: false, 'x-profile-id': 'profile-1' });
    await api.setVoiceNumber('+12125550100', { status: 'ACTIVE' });
    assert.ok(!('agent_id' in (lastArgs('voice.update')[1] as Params)));
  });

  test('rotate and test return what Sent answered', async () => {
    const api = createSent({ sandbox: false }, stub.client).forProfile('profile-1');
    assert.equal(await api.rotateCallbackSecret('+12125550100'), 'whsec_rotated');
    assert.deepEqual(await api.testCallback('+12125550100'), { outcome: 'ok', message: null });
    assert.deepEqual(lastArgs('voice.rotateSecret')[1], { sandbox: false, 'x-profile-id': 'profile-1' });
  });
});

describe('an agent change Sent says changes nothing', () => {
  test('is read back from Sent instead of failing, because the agent is already as asked', async () => {
    // Seen live on 2026-12-16: 400 VALIDATION_001 "The body changes nothing." when the agent already held the limits.
    const refusal = new SentDmClient.BadRequestError(400, { error: { code: 'VALIDATION_001', message: 'The body changes nothing.' } }, 'm', new Headers());
    stub.client.voice.agents.update = (() => Promise.reject(refusal)) as never;
    const agent = await createSent({ sandbox: false }, stub.client).forProfile('profile-1').updateAgent('agent_1', { limits });
    assert.equal(agent.id, 'agent_1');
    assert.equal(lastArgs('agents.retrieve')[0], 'agent_1');
  });

  test('any other 400 is still an error', async () => {
    const refusal = new SentDmClient.BadRequestError(400, { error: { code: 'VALIDATION_001', message: 'The agent is invalid' } }, 'm', new Headers());
    stub.client.voice.agents.update = (() => Promise.reject(refusal)) as never;
    await assert.rejects(createSent({ sandbox: false }, stub.client).forProfile('profile-1').updateAgent('agent_1', { limits }), /invalid/);
  });
});

describe('x-profile-id', () => {
  test('is on every voice request of a profile scoped client', async () => {
    const api = createSent({ sandbox: false }, stub.client).forProfile('profile-7');
    await api.createAgent(spec, 'k');
    await api.updateAgent('agent_1', { limits });
    await api.getAgent('agent_1');
    await api.deleteAgent('agent_1');
    await api.addVoiceNumber({ number: null, areaCode: null, callbackUrl: 'https://x.example', agentId: null, idempotencyKey: 'k' });
    await api.getVoiceNumber('+12125550100');
    await api.setVoiceNumber('+12125550100', { status: 'ACTIVE' });
    await api.rotateCallbackSecret('+12125550100');
    await api.testCallback('+12125550100');
    await api.listCalls({ number: '+12125550100', limit: 10 });
    const scoped = stub.calls.filter((c) => !c.op.startsWith('senderProfiles'));
    assert.equal(scoped.length, 10);
    for (const call of scoped) {
      const params = call.args.find((arg) => typeof arg === 'object' && arg !== null && 'x-profile-id' in (arg as Params)) as Params | undefined;
      assert.equal(params?.['x-profile-id'], 'profile-7', call.op);
    }
  });

  test('a voice token is minted with the identity, the number and the ttl, scoped to the profile, and only the token goes on', async () => {
    const minted = await createSent({ sandbox: false }, stub.client).forProfile('profile-7').mintVoiceToken({ identity: 'op-t1-a', number: '+12125550100', ttlSeconds: 300 });
    assert.deepEqual(lastArgs('tokens.create')[0], { identity: 'op-t1-a', number: '+12125550100', ttl: 300, sandbox: false, 'x-profile-id': 'profile-7' });
    assert.deepEqual(minted, { token: 'vt_opaque.signature', identity: 'op-t1-a', number: '+12125550100', expiresAt: '2026-12-16T12:05:00+00:00' });
  });

  test('the organization requests carry none', async () => {
    const org = createSent({ sandbox: false }, stub.client).organization;
    await org.createProfile({ name: 'Maple', billing: 'organization', idempotencyKey: 'p' });
    await org.listWebhooks();
    await org.createCallWebhook({ url: 'https://x.example/webhooks/sent', idempotencyKey: 'w' });
    await org.me();
    await org.deleteProfile('profile-1');
    for (const call of stub.calls) assert.ok(!JSON.stringify(call.args).includes('x-profile-id'), call.op);
  });
});

describe('profiles and webhooks', () => {
  test('a profile is created with the name, inherited billing when the organization pays, and the idempotency key', async () => {
    const created = await createSent({ sandbox: false }, stub.client).organization.createProfile({ name: 'Maple Street Dental', billing: 'organization', idempotencyKey: 't1-profile' });
    assert.deepEqual(lastArgs('senderProfiles.create')[0], { name: 'Maple Street Dental', short_name: 'Maple Stree', billing: { inherit: true }, sandbox: false, 'Idempotency-Key': 't1-profile' });
    assert.deepEqual(created, { profileId: 'profile-1' });
  });

  test('the short name Sent requires is derived from the tenant name: 3 to 11 characters of letters, digits and spaces, with a letter', () => {
    const valid = /^(?=.*[A-Za-z])[A-Za-z0-9 ]{3,11}$/;
    for (const name of ['Maple Street Dental', 'north-e2e-live', 'Joey\'s Lobsters', 'A1', '12', '--', 'Zoë', '  Spaced   out  name here ', 'x'.repeat(200)]) assert.match(shortNameOf(name), valid, name);
    assert.equal(shortNameOf('Maple Street Dental'), 'Maple Stree');
    assert.equal(shortNameOf('north-e2e-live'), 'north e2e l');
    assert.equal(shortNameOf('Lakeside'), 'Lakeside');
    assert.equal(shortNameOf('12'), 'Tenant');
  });

  test('a tenant that pays for itself sends no billing block, and the one time api key is never returned', async () => {
    const created = await createSent({ sandbox: false }, stub.client).organization.createProfile({ name: 'Maple', billing: 'tenant', idempotencyKey: 'k' });
    assert.ok(!('billing' in (lastArgs('senderProfiles.create')[0] as Params)));
    assert.ok(!JSON.stringify(created).includes('sk_never_read'));
  });

  test('deleting a profile that is already gone counts as deleted', async () => {
    const gone = stubClient();
    gone.client.senderProfiles.delete = (() => Promise.reject(new SentDmClient.NotFoundError(404, {}, 'x', new Headers()))) as never;
    await createSent({ sandbox: false }, gone.client).organization.deleteProfile('profile-1');
    gone.client.senderProfiles.delete = (() => Promise.reject(new SentDmClient.InternalServerError(500, {}, 'x', new Headers()))) as never;
    await assert.rejects(createSent({ sandbox: false }, gone.client).organization.deleteProfile('profile-1'));
  });

  test('the call webhook subscribes to call events and is inheritable by every sender profile', async () => {
    const hook = await createSent({ sandbox: false }, stub.client).organization.createCallWebhook({ url: 'https://voice.example.com/webhooks/sent', idempotencyKey: 'w-1' });
    assert.deepEqual(lastArgs('webhooks.create')[0], {
      display_name: 'Voice platform call events',
      endpoint_url: 'https://voice.example.com/webhooks/sent',
      event_types: ['call'],
      is_inheritable: true,
      sandbox: false,
      'Idempotency-Key': 'w-1',
    });
    assert.deepEqual(hook, { id: 'wh_1', signingSecret: 'whsec_hook' });
  });

  test('listing webhooks keeps the fields the setup check reads and skips entries without an address', async () => {
    const found = await createSent({ sandbox: false }, stub.client).organization.listWebhooks();
    assert.deepEqual(found, [{ id: 'wh_1', url: 'https://voice.example.com/webhooks/sent', eventTypes: ['call'], inheritable: true, active: true }]);
  });
});

describe('sandbox mode', () => {
  test('every mutation of a real profile carries sandbox: true', async () => {
    const api = createSent({ sandbox: true }, stub.client).forProfile('profile-real');
    await api.createAgent(spec, 'k');
    await api.updateAgent('agent_1', { limits });
    await api.deleteAgent('agent_1');
    await api.addVoiceNumber({ number: null, areaCode: null, callbackUrl: 'https://x.example', agentId: null, idempotencyKey: 'k' });
    await api.setVoiceNumber('+12125550100', { status: 'ACTIVE' });
    await api.rotateCallbackSecret('+12125550100');
    await api.testCallback('+12125550100');
    for (const call of stub.calls) assert.equal((call.args.find((a) => typeof a === 'object' && a !== null && 'sandbox' in (a as Params)) as Params).sandbox, true, call.op);
  });

  test('a sandbox profile id is a stand in that never reaches Sent', async () => {
    const sent = createSent({ sandbox: true }, stub.client);
    const api = sent.forProfile(`${SANDBOX_PROFILE_PREFIX}abc`);
    const agent = await api.createAgent(spec, 'k');
    assert.match(agent.id, /^agent_/);
    assert.match(agent.signingSecret ?? '', /^whsec_/);
    const added = await api.addVoiceNumber({ number: null, areaCode: '415', callbackUrl: 'https://x.example', agentId: agent.id, idempotencyKey: 'k' });
    assert.equal(added.number, '+14155550100');
    assert.equal((await api.getVoiceNumber(added.number))?.routesTo, 'agent_pending');
    assert.equal((await api.setVoiceNumber(added.number, { status: 'INACTIVE' })).status, 'INACTIVE');
    assert.equal((await api.updateAgent(agent.id, { limits: { ...limits, maxConcurrentCalls: 9 } })).limits.maxConcurrentCalls, 9);
    assert.equal(await api.getVoiceNumber('+19999999999'), null);
    assert.deepEqual(await api.listCalls({ number: added.number, limit: 5 }), []);
    await api.deleteAgent(agent.id);
    assert.equal(await api.getAgent(agent.id), null);
    assert.equal(stub.calls.length, 0);
  });

  test('a sandbox profile mints a token that is only a stand in', async () => {
    const api = createSent({ sandbox: true }, stub.client).forProfile(`${SANDBOX_PROFILE_PREFIX}abc`);
    const minted = await api.mintVoiceToken({ identity: 'op-t1-a', number: '+12125550100', ttlSeconds: 300 });
    assert.match(minted.token, /^vt_sandbox_/);
    assert.equal(minted.identity, 'op-t1-a');
    assert.equal(minted.number, '+12125550100');
    assert.ok(Date.parse(minted.expiresAt) > Date.now());
    assert.equal(stub.calls.length, 0);
  });

  test('a sandbox profile is validated by Sent, and its delete is never sent', async () => {
    const sandboxClient = stubClient();
    sandboxClient.client.senderProfiles.create = ((params: Params) => {
      sandboxClient.calls.push({ op: 'senderProfiles.create', args: [params] });
      return { withResponse: async () => ({ data: { data: { id: 'an-id-sent-made-up-for-nothing' } }, response: new Response(null, { status: 201 }) }) };
    }) as never;
    const org = createSent({ sandbox: true }, sandboxClient.client).organization;
    const created = await org.createProfile({ name: 'Maple', billing: 'organization', idempotencyKey: 'k' });
    assert.match(created.profileId, /^sandbox-/);
    assert.ok(!created.profileId.includes('an-id-sent-made-up-for-nothing'));
    assert.equal((lastArgsOf(sandboxClient, 'senderProfiles.create')[0] as Params).sandbox, true);
    await org.deleteProfile(created.profileId);
    assert.equal(sandboxClient.calls.filter((c) => c.op === 'senderProfiles.delete').length, 0);
  });

  test('a profile that Sent answers without an id outside sandbox mode is an error', async () => {
    const empty = stubClient();
    empty.client.senderProfiles.create = (() => ({ withResponse: async () => ({ data: { data: {} }, response: new Response(null, { status: 201 }) }) })) as never;
    await assert.rejects(createSent({ sandbox: false }, empty.client).organization.createProfile({ name: 'Maple', billing: 'organization', idempotencyKey: 'k' }), /without a profile id/);
  });
});

const lastArgsOf = (s: ReturnType<typeof stubClient>, op: string) => s.calls.filter((c) => c.op === op).at(-1)?.args as unknown[];

describe('reading calls', () => {
  test('maps Sent statuses and picks the other party by direction', async () => {
    const records = await createSent({ sandbox: false }, stub.client).forProfile('profile-1').listCalls({ number: '+12125550100', limit: 10 });
    assert.equal(records.length, 2);
    assert.deepEqual(lastArgs('calls.list')[0], { number: '+12125550100', page_size: 10, 'x-profile-id': 'profile-1' });
    const [inbound, outbound] = records;
    assert.equal(inbound?.status, 'completed');
    assert.equal(inbound?.peerCountry, 'GB');
    assert.equal(inbound?.peerMasked, '+4420****0123');
    assert.equal(inbound?.mode, 'agent');
    assert.equal(outbound?.status, 'failed');
    assert.equal(outbound?.peerCountry, 'US');
    assert.equal(outbound?.failureReason, 'no_answer');
  });

  test('the limit stops the read early', async () => {
    const records = await createSent({ sandbox: false }, stub.client).forProfile('profile-1').listCalls({ number: '+12125550100', limit: 1 });
    assert.equal(records.length, 1);
  });

  test('every Sent status maps to a local one', () => {
    const map = (status: string) => toCallRecord({ id: 'c', number: '+12125550100', status })?.status;
    assert.deepEqual(['INITIATED', 'RINGING', 'ANSWERED', 'COMPLETED', 'FAILED', 'NO_ANSWER', 'REJECTED', 'completed', 'odd'].map(map), ['initiated', 'initiated', 'answered', 'completed', 'failed', 'failed', 'failed', 'completed', 'initiated']);
  });

  test('a record with no id or number is skipped', () => {
    assert.equal(toCallRecord({ number: '+12125550100' }), null);
    assert.equal(toCallRecord({ id: 'c' }), null);
  });
});

describe('error text', () => {
  const sdkError = (status: number, code: string, message = 'm', details?: Record<string, string[]>) => {
    const body = { error: { code, message, ...(details && { details }) }, meta: { request_id: 'req_1' } };
    const Class = { 400: SentDmClient.BadRequestError, 401: SentDmClient.AuthenticationError, 403: SentDmClient.PermissionDeniedError, 404: SentDmClient.NotFoundError, 409: SentDmClient.ConflictError, 429: SentDmClient.RateLimitError, 500: SentDmClient.InternalServerError }[status as 400]!;
    return new Class(status as 400, body, message, new Headers());
  };

  test('the voice agent cap explains why each tenant needs an agent', () => {
    const explained = explainSentError(sdkError(409, 'BUSINESS_031', 'This account may hold at most 20 voice agents.'));
    assert.equal(explained?.status, 409);
    assert.equal(explained?.code, 'BUSINESS_031');
    assert.equal(explained?.requestId, 'req_1');
    assert.match(explained?.fix ?? '', /own voice agent/);
    assert.match(explained?.message ?? '', /at most 20 voice agents/);
  });

  test('a 400 lists each field that was refused', () => {
    const err = sdkError(400, 'VALIDATION_001', 'The agent is invalid', { 'limits.allowed_countries': ['Name at least one country.'] });
    assert.match(sentRejection(err) ?? '', /limits\.allowed_countries: Name at least one country\./);
    assert.equal(explainSentError(err)?.status, 400);
  });

  test('a 403 shows what Sent said, and only a 401 blames the API key', () => {
    const err = sdkError(403, 'BUSINESS_034', 'The account is not ready to run agents.', { billing_auto_charge: ['Turn on auto-charge.'] });
    const explained = explainSentError(err);
    assert.equal(explained?.status, 502);
    assert.equal(explained?.code, 'BUSINESS_034');
    assert.match(explained?.message ?? '', /not ready to run agents.*billing_auto_charge: Turn on auto-charge\./);
    assert.doesNotMatch(explained?.message ?? '', /API key/);
    assert.match(explained?.fix ?? '', /auto-charge/);
    assert.match(explainSentError(sdkError(403, 'BUSINESS_023'))?.message ?? '', /Sent refused the request/);
  });

  test('authentication, missing resources, rate limits and outages each get their own sentence', () => {
    assert.match(explainSentError(sdkError(401, 'AUTH_001'))?.message ?? '', /SENT_DM_API_KEY/);
    assert.equal(explainSentError(sdkError(404, 'RESOURCE_013'))?.status, 502);
    assert.equal(explainSentError(sdkError(429, 'RATE_001'))?.status, 429);
    assert.equal(explainSentError(sdkError(500, 'X'))?.status, 502);
    assert.equal(explainSentError(new SentDmClient.APIConnectionError({}))?.status, 503);
    assert.equal(explainSentError(new Error('plain')), undefined);
  });

  test('call failure reasons from Sent are explained, and unknown ones are not invented', () => {
    assert.match(explainCallFailure('agent_busy') ?? '', /maximum concurrent calls/);
    assert.match(explainCallFailure('concurrent_call_limit') ?? '', /whole Sent account/);
    assert.equal(explainCallFailure('something_new'), null);
    assert.equal(explainCallFailure(null), null);
  });
});
