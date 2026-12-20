import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { DuplicateError, type CallEvent, type NewTenant, type Store } from '../src/store';
import { openTestStore } from './store-open';

let store: Store;
let close: () => Promise<void>;
const T0 = new Date('2026-12-15T12:00:00Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

beforeEach(async () => {
  ({ store, close } = await openTestStore());
});
afterEach(async () => {
  await close();
});

const tenantInput = (n: number, overrides: Partial<NewTenant> = {}): NewTenant => ({
  id: `t${n}`,
  name: `Tenant ${n}`,
  billing: 'organization',
  routing: 'agent',
  greeting: null,
  websocketUrl: null,
  forwardNumber: null,
  number: null,
  areaCode: null,
  maxConcurrentCalls: 2,
  allowedCountries: ['US'],
  maxCallSeconds: 3600,
  ...overrides,
});

async function seed(n: number, profile = `p${n}`, number = `+1212555010${n}`) {
  await store.insertTenant(tenantInput(n), T0);
  return (await store.updateTenant(`t${n}`, { profileId: profile, number }, T0))!;
}

const event = (callId: string, name: string, overrides: Partial<CallEvent> = {}): CallEvent => ({
  event: name,
  callId,
  number: '+12125550101',
  mode: 'inapp',
  agentId: null,
  occurredAt: T0.toISOString(),
  durationSeconds: null,
  price: null,
  reason: null,
  ...overrides,
});

const admit = (tenantId: string, callId: string, now: Date, max = 2, reason: 'country_not_allowed' | null = null) =>
  store.admitCall(
    { tenantId, callId, number: '+12125550101', direction: 'inbound', peerCountry: 'US', peerMasked: '+1212***0142', now, staleAfterSeconds: 3900 },
    (live) => (reason ? { admit: false, reason } : live >= max ? { admit: false, reason: 'concurrent_limit' } : { admit: true }),
  );

describe('tenants', () => {
  test('insert, read, list and update', async () => {
    const created = await store.insertTenant(tenantInput(1, { allowedCountries: ['US', 'CA'] }), T0);
    assert.equal(created.status, 'provisioning');
    assert.deepEqual(created.allowedCountries, ['US', 'CA']);
    assert.equal(created.suspended, false);
    const updated = await store.updateTenant('t1', { profileId: 'p1', number: '+12125550101', suspended: true, allowedCountries: null, maxConcurrentCalls: 7 }, at(5));
    assert.equal(updated?.profileId, 'p1');
    assert.equal(updated?.suspended, true);
    assert.equal(updated?.allowedCountries, null);
    assert.equal(updated?.maxConcurrentCalls, 7);
    assert.equal(updated?.updatedAt, at(5).toISOString());
    assert.equal((await store.getTenantByProfile('p1'))?.id, 't1');
    assert.equal((await store.getTenantByNumber('+12125550101'))?.id, 't1');
    assert.equal((await store.listTenants()).length, 1);
  });

  test('names are unique ignoring case and spacing, profiles and numbers are unique', async () => {
    await seed(1);
    await assert.rejects(store.insertTenant(tenantInput(2, { name: '  tenant   1 ' }), T0), (err) => err instanceof DuplicateError && err.field === 'name');
    await store.insertTenant(tenantInput(2), T0);
    await assert.rejects(store.updateTenant('t2', { profileId: 'p1' }, T0), (err) => err instanceof DuplicateError && err.field === 'profile');
    await assert.rejects(store.updateTenant('t2', { number: '+12125550101' }, T0), (err) => err instanceof DuplicateError && err.field === 'number');
  });

  test('an unknown id reads as undefined and updating it changes nothing', async () => {
    assert.equal(await store.getTenant('nope'), undefined);
    assert.equal(await store.updateTenant('nope', { suspended: true }, T0), undefined);
  });

  test('deleting a tenant removes its calls and only its calls', async () => {
    await seed(1);
    await seed(2);
    await admit('t1', 'c1', T0);
    await admit('t2', 'c2', T0);
    assert.equal(await store.deleteTenant('t1'), true);
    assert.equal(await store.deleteTenant('t1'), false);
    assert.equal((await store.listCalls('t1', { limit: 10 })).length, 0);
    assert.equal((await store.listCalls('t2', { limit: 10 })).length, 1);
  });
});

describe('admitCall', () => {
  test('admits up to the limit and turns the next call away', async () => {
    await seed(1);
    assert.equal((await admit('t1', 'c1', T0)).call.decision, 'admitted');
    assert.equal((await admit('t1', 'c2', at(1))).call.decision, 'admitted');
    const third = await admit('t1', 'c3', at(2));
    assert.equal(third.call.decision, 'rejected');
    assert.equal(third.call.decisionReason, 'concurrent_limit');
    assert.equal(third.call.status, 'rejected');
    assert.equal(await store.countLive('t1', at(3), 3900), 2);
  });

  test('a rejected call does not use a slot', async () => {
    await seed(1);
    await admit('t1', 'c1', T0, 1);
    await admit('t1', 'c2', T0, 1);
    await admit('t1', 'c3', T0, 1);
    assert.equal(await store.countLive('t1', T0, 3900), 1);
  });

  test('a repeated question for the same call id gets the stored decision and writes nothing', async () => {
    await seed(1);
    const first = await admit('t1', 'c1', T0, 1);
    const again = await admit('t1', 'c1', at(1), 1);
    assert.equal(again.replay, true);
    assert.equal(again.call.decision, 'admitted');
    // The retry is not counted against the limit as a second call.
    assert.equal(await store.countLive('t1', at(1), 3900), 1);
    assert.equal(first.replay, false);
  });

  test('a replay of a rejected call stays rejected even after a slot frees up', async () => {
    await seed(1);
    await admit('t1', 'c1', T0, 1);
    const rejected = await admit('t1', 'c2', T0, 1);
    await store.applyCallEvent('e1', 't1', event('c1', 'call.completed'), at(1));
    const replay = await admit('t1', 'c2', at(2), 1);
    assert.equal(rejected.call.decision, 'rejected');
    assert.equal(replay.replay, true);
    assert.equal(replay.call.decision, 'rejected');
  });

  test('simultaneous questions cannot take more slots than the limit', async () => {
    await seed(1);
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => admit('t1', `race-${i}`, T0, 3)));
    assert.equal(results.filter((r) => r.call.decision === 'admitted').length, 3);
    assert.equal(results.filter((r) => r.call.decision === 'rejected').length, 9);
    assert.equal(await store.countLive('t1', T0, 3900), 3);
  });

  test('the decision is computed from the live count of this tenant only', async () => {
    await seed(1);
    await seed(2);
    await admit('t1', 'a1', T0, 1);
    assert.equal((await admit('t1', 'a2', T0, 1)).call.decision, 'rejected');
    assert.equal((await admit('t2', 'b1', T0, 1)).call.decision, 'admitted');
  });

  test('a row made by call.initiated before the question gets its decision without counting itself', async () => {
    await seed(1);
    await store.applyCallEvent('e1', 't1', event('c1', 'call.initiated'), T0);
    const admission = await admit('t1', 'c1', at(1), 1);
    assert.equal(admission.call.decision, 'admitted');
    assert.equal(admission.call.direction, 'inbound');
    assert.equal(admission.call.peerCountry, 'US');
    assert.equal(admission.replay, false);
  });

  test('a row made by call.initiated that the question then rejects ends as rejected', async () => {
    await seed(1);
    await store.applyCallEvent('e1', 't1', event('c1', 'call.initiated'), T0);
    const admission = await admit('t1', 'c1', at(1), 1, 'country_not_allowed');
    assert.equal(admission.call.status, 'rejected');
    assert.equal(admission.call.decisionReason, 'country_not_allowed');
    assert.ok(admission.call.endedAt);
  });

  test('a call id that another tenant already holds is refused and merged into nothing', async () => {
    await seed(1);
    await seed(2);
    await admit('t1', 'shared', T0);
    await assert.rejects(admit('t2', 'shared', T0), (err) => err instanceof DuplicateError && err.field === 'call');
    assert.equal((await store.listCalls('t2', { limit: 5 })).length, 0);
  });

  test('a call that never ended stops counting after the stale window', async () => {
    await seed(1);
    await admit('t1', 'c1', T0);
    assert.equal(await store.countLive('t1', at(3899), 3900), 1);
    assert.equal(await store.countLive('t1', at(3901), 3900), 0);
    const later = await admit('t1', 'c2', at(3901), 1);
    assert.equal(later.call.decision, 'admitted');
  });
});

describe('applyCallEvent', () => {
  test('the same event id applies once', async () => {
    await seed(1);
    await admit('t1', 'c1', T0);
    const done = event('c1', 'call.completed', { durationSeconds: 42, price: 0.0105 });
    assert.equal(await store.applyCallEvent('evt-1', 't1', done, at(60)), 'applied');
    assert.equal(await store.applyCallEvent('evt-1', 't1', done, at(61)), 'duplicate');
    assert.equal(await store.applyCallEvent('evt-1', 't1', { ...done, price: 99 }, at(62)), 'duplicate');
    const call = (await store.getCall('t1', 'c1'))!;
    assert.equal(call.price, 0.0105);
    assert.equal(call.status, 'completed');
    assert.equal(call.durationSeconds, 42);
    assert.equal((await store.usage('t1', T0)).price, 0.0105);
  });

  test('the same event id is a duplicate whichever tenant it is applied for', async () => {
    await seed(1);
    await seed(2);
    assert.equal(await store.applyCallEvent('evt-1', 't1', event('c1', 'call.initiated'), T0), 'applied');
    assert.equal(await store.applyCallEvent('evt-1', 't2', event('c2', 'call.initiated'), T0), 'duplicate');
  });

  test('events that arrive out of order never move a call backwards', async () => {
    await seed(1);
    await store.applyCallEvent('e3', 't1', event('c1', 'call.completed', { durationSeconds: 10, price: 0.5 }), at(30));
    await store.applyCallEvent('e1', 't1', event('c1', 'call.initiated'), at(31));
    await store.applyCallEvent('e2', 't1', event('c1', 'call.answered'), at(32));
    const call = (await store.getCall('t1', 'c1'))!;
    assert.equal(call.status, 'completed');
    assert.equal(call.price, 0.5);
    assert.equal(await store.countLive('t1', at(33), 3900), 0);
  });

  test('a call goes initiated, answered, completed and records its end', async () => {
    await seed(1);
    await store.applyCallEvent('e1', 't1', event('c1', 'call.initiated'), T0);
    assert.equal((await store.getCall('t1', 'c1'))?.status, 'initiated');
    await store.applyCallEvent('e2', 't1', event('c1', 'call.answered', { mode: 'agent', agentId: 'agent_1' }), at(2));
    await store.applyCallEvent('e3', 't1', event('c1', 'call.agent_connected'), at(3));
    const live = (await store.getCall('t1', 'c1'))!;
    assert.equal(live.status, 'answered');
    assert.equal(live.mode, 'inapp');
    assert.equal(live.agentConnected, true);
    await store.applyCallEvent('e4', 't1', event('c1', 'call.completed', { durationSeconds: 61, price: 0.02, occurredAt: at(64).toISOString() }), at(64));
    const done = (await store.getCall('t1', 'c1'))!;
    assert.equal(done.status, 'completed');
    assert.equal(done.endedAt, at(64).toISOString());
  });

  test('the first final state stays, and a late completed event still fills in its price', async () => {
    await seed(1);
    await store.applyCallEvent('e1', 't1', event('c1', 'call.failed', { reason: 'no_answer' }), T0);
    await store.applyCallEvent('e2', 't1', event('c1', 'call.completed', { durationSeconds: 5, price: 0.1 }), at(1));
    const call = (await store.getCall('t1', 'c1'))!;
    assert.equal(call.status, 'failed');
    assert.equal(call.failureReason, 'no_answer');
    assert.equal(call.price, 0.1);
  });

  test('call.failed after our own rejection leaves it rejected', async () => {
    await seed(1);
    await admit('t1', 'c1', T0, 1, 'country_not_allowed');
    await store.applyCallEvent('e1', 't1', event('c1', 'call.failed', { reason: 'rejected' }), at(1));
    const call = (await store.getCall('t1', 'c1'))!;
    assert.equal(call.status, 'rejected');
    assert.equal(call.failureReason, null);
  });

  test('a recording event is recorded as seen and creates no call', async () => {
    await seed(1);
    assert.equal(await store.applyCallEvent('e1', 't1', event('c1', 'call.recording_ready'), T0), 'applied');
    assert.equal(await store.getCall('t1', 'c1'), undefined);
    assert.equal(await store.applyCallEvent('e1', 't1', event('c1', 'call.recording_ready'), T0), 'duplicate');
  });

  test('an event for a call id of another tenant is dropped without touching that call', async () => {
    await seed(1);
    await seed(2);
    await admit('t1', 'c1', T0);
    await store.applyCallEvent('e1', 't2', event('c1', 'call.completed', { price: 9 }), at(1));
    const call = (await store.getCall('t1', 'c1'))!;
    assert.equal(call.status, 'initiated');
    assert.equal(call.price, null);
    assert.equal(await store.getCall('t2', 'c1'), undefined);
  });

  test('old event ids are pruned', async () => {
    await seed(1);
    await store.applyCallEvent('old', 't1', event('c1', 'call.initiated'), T0);
    await store.pruneEvents(at(10));
    assert.equal(await store.applyCallEvent('old', 't1', event('c1', 'call.answered'), at(11)), 'applied');
  });
});

describe('reading calls', () => {
  test('calls are listed newest first, filtered by status, and always for one tenant', async () => {
    await seed(1);
    await seed(2);
    await admit('t1', 'a', T0);
    await admit('t1', 'b', at(10));
    await admit('t2', 'x', at(20));
    await store.applyCallEvent('e1', 't1', event('a', 'call.completed'), at(30));
    assert.deepEqual((await store.listCalls('t1', { limit: 10 })).map((c) => c.id), ['b', 'a']);
    assert.deepEqual((await store.listCalls('t1', { limit: 10, status: 'completed' })).map((c) => c.id), ['a']);
    assert.deepEqual((await store.listCalls('t1', { limit: 1 })).map((c) => c.id), ['b']);
    assert.equal(await store.getCall('t1', 'x'), undefined);
    assert.equal((await store.getCall('t2', 'x'))?.id, 'x');
  });

  test('usage counts calls, outcomes, limit hits, minutes and price per tenant', async () => {
    await seed(1);
    await seed(2);
    await admit('t1', 'ok', T0, 5);
    await store.applyCallEvent('e1', 't1', event('ok', 'call.completed', { durationSeconds: 90, price: 0.03 }), at(5));
    await admit('t1', 'still-live', T0, 5);
    await admit('t1', 'busy', T0, 1);
    await admit('t1', 'geo', T0, 5, 'country_not_allowed');
    await store.applyCallEvent('e2', 't1', event('agentbusy', 'call.failed', { reason: 'agent_busy', mode: 'agent' }), at(6));
    await store.applyCallEvent('e3', 't1', event('cap', 'call.failed', { reason: 'concurrent_call_limit' }), at(7));
    await admit('t2', 'other', T0, 5);
    const usage = await store.usage('t1', T0);
    assert.deepEqual(usage, { calls: 6, completed: 1, failed: 2, rejected: 2, limitHits: 3, accountCapHits: 1, seconds: 90, price: 0.03 });
    const all = await store.usageByTenant(T0);
    assert.equal(all.get('t2')?.calls, 1);
    assert.equal(all.get('t1')?.calls, 6);
    assert.equal((await store.usage('t1', at(1000))).calls, 0);
  });

  test('a call still initiated after the setup window with no activity stops counting, an answered one keeps counting', async () => {
    await seed(1);
    await admit('t1', 'stuck', T0, 5);
    await admit('t1', 'talking', T0, 5);
    await store.applyCallEvent('e-answered', 't1', event('talking', 'call.answered', { occurredAt: at(5).toISOString() }), at(5));
    assert.equal(await store.countLive('t1', at(119), 3900, 120), 2);
    assert.equal(await store.countLive('t1', at(121), 3900, 120), 1);
    assert.equal(await store.countLive('t1', at(121), 3900), 2, 'without a setup window the old rule applies');
    assert.equal((await store.liveByTenant(at(121), 120)).get('t1'), 1);
  });

  test('a stuck initiated call does not hold the slot of a new call once the setup window has passed', async () => {
    await seed(1);
    await admit('t1', 'stuck', T0, 1);
    const withWindow = (callId: string, now: Date) =>
      store.admitCall(
        { tenantId: 't1', callId, number: '+12125550101', direction: 'inbound', peerCountry: 'US', peerMasked: '+1212***0142', now, staleAfterSeconds: 3900, setupSeconds: 120 },
        (live) => (live >= 1 ? { admit: false, reason: 'concurrent_limit' } : { admit: true }),
      );
    assert.equal((await withWindow('early', at(60))).call.decision, 'rejected');
    assert.equal((await withWindow('late', at(130))).call.decision, 'admitted');
  });

  test('a call that is really connected is never dropped from the count by the setup window', async () => {
    await seed(1);
    await admit('t1', 'live', T0, 1);
    await store.applyCallEvent('e1', 't1', event('live', 'call.answered', { occurredAt: at(10).toISOString() }), at(10));
    assert.equal(await store.countLive('t1', at(1800), 3900, 120), 1);
  });

  test('liveByTenant counts each tenant on its own', async () => {
    await seed(1);
    await seed(2);
    await admit('t1', 'a', T0, 5);
    await admit('t1', 'b', T0, 5);
    await admit('t2', 'c', T0, 5);
    const live = await store.liveByTenant(at(1));
    assert.equal(live.get('t1'), 2);
    assert.equal(live.get('t2'), 1);
  });
});

describe('upsertSentCalls', () => {
  const record = (id: string, status: 'initiated' | 'completed' | 'failed', extra = {}) => ({
    id,
    number: '+12125550101',
    direction: 'inbound' as const,
    mode: 'agent',
    agentId: 'agent_1',
    status,
    peerMasked: '+1212***0142',
    peerCountry: 'US',
    failureReason: null,
    durationSeconds: 30,
    price: 0.02,
    startedAt: T0.toISOString(),
    endedAt: status === 'initiated' ? null : at(30).toISOString(),
    ...extra,
  });

  test('inserts calls it has not seen and settles a live call that Sent shows as ended', async () => {
    await seed(1);
    await admit('t1', 'stuck', T0, 5);
    assert.equal(await store.countLive('t1', at(60), 3900), 1);
    const changed = await store.upsertSentCalls('t1', [record('stuck', 'completed'), record('new', 'completed')], at(60));
    assert.equal(changed, 2);
    assert.equal(await store.countLive('t1', at(61), 3900), 0);
    const settled = (await store.getCall('t1', 'stuck'))!;
    assert.equal(settled.status, 'completed');
    assert.equal(settled.durationSeconds, 30);
    assert.equal((await store.getCall('t1', 'new'))?.peerCountry, 'US');
  });

  test('reading a call Sent still lists as live does not restart the clock that ends its count', async () => {
    await seed(1);
    await admit('t1', 'stuck', T0, 5);
    await store.upsertSentCalls('t1', [record('stuck', 'initiated')], at(3000));
    assert.equal(await store.countLive('t1', at(3000), 3900), 1);
    assert.equal(await store.countLive('t1', at(3950), 3900), 0);
  });

  test('a call Sent shows with an end time is settled even when its status still reads initiated', async () => {
    await seed(1);
    await admit('t1', 'odd', T0, 5);
    await store.upsertSentCalls('t1', [record('odd', 'initiated', { endedAt: at(30).toISOString(), durationSeconds: 30 })], at(60));
    const settled = (await store.getCall('t1', 'odd'))!;
    assert.equal(settled.status, 'completed');
    assert.equal(await store.countLive('t1', at(61), 3900), 0);
    await admit('t1', 'odd2', T0, 5);
    await store.upsertSentCalls('t1', [record('odd2', 'initiated', { endedAt: at(30).toISOString(), failureReason: 'no_answer' })], at(60));
    assert.equal((await store.getCall('t1', 'odd2'))?.status, 'failed');
  });

  test('a call this app rejected stays rejected when Sent lists it as failed', async () => {
    await seed(1);
    await admit('t1', 'c1', T0, 1, 'country_not_allowed');
    await store.upsertSentCalls('t1', [record('c1', 'failed', { failureReason: 'rejected' })], at(5));
    assert.equal((await store.getCall('t1', 'c1'))?.status, 'rejected');
  });

  test('it never takes over a call that another tenant holds', async () => {
    await seed(1);
    await seed(2);
    await admit('t1', 'c1', T0, 5);
    assert.equal(await store.upsertSentCalls('t2', [record('c1', 'completed')], at(5)), 0);
    assert.equal((await store.getCall('t1', 'c1'))?.status, 'initiated');
  });
});

describe('settleUnlisted', () => {
  test('closes a live call that Sent no longer lists, only when the list reaches back to the call and the call is old enough', async () => {
    await seed(1);
    await admit('t1', 'old-unlisted', T0, 9);
    await admit('t1', 'old-listed', T0, 9);
    await admit('t1', 'young-unlisted', at(100), 9);
    await admit('t1', 'older-than-list', at(-5000), 9);
    await store.applyCallEvent('e1', 't1', event('old-unlisted', 'call.answered'), at(1));
    // The list reaches back to T0 minus 10 seconds, so it covers every call except the one that started 5000 seconds earlier.
    const changed = await store.settleUnlisted('t1', { number: '+12125550101', listedIds: ['old-listed'], coveredFrom: at(-10).toISOString(), olderThan: at(50) }, at(200));
    assert.equal(changed, 1);
    const closed = (await store.getCall('t1', 'old-unlisted'))!;
    assert.equal(closed.status, 'failed');
    assert.equal(closed.failureReason, 'lost_track');
    assert.equal(closed.endedAt, at(200).toISOString());
    assert.equal((await store.getCall('t1', 'old-listed'))?.status, 'initiated');
    assert.equal((await store.getCall('t1', 'young-unlisted'))?.status, 'initiated');
    assert.equal((await store.getCall('t1', 'older-than-list'))?.status, 'initiated');
  });

  test('a list that covers all the history (coveredFrom null) settles every old unlisted live call, and never touches another tenant', async () => {
    await seed(1);
    await seed(2);
    await admit('t1', 'a', T0, 9);
    await admit('t2', 'b', T0, 9);
    assert.equal(await store.settleUnlisted('t1', { number: '+12125550101', listedIds: [], coveredFrom: null, olderThan: at(50) }, at(200)), 1);
    assert.equal((await store.getCall('t2', 'b'))?.status, 'initiated');
  });
});

describe('unattributed events', () => {
  test('are kept newest first and bounded', async () => {
    for (let i = 0; i < 520; i++) {
      await store.recordUnattributed({ eventId: `e${i}`, accountId: 'org', event: 'call.initiated', receivedAt: at(i).toISOString(), reason: 'test', body: 'x'.repeat(30_000) });
    }
    const listed = await store.listUnattributed(1000);
    assert.equal(listed.length, 500);
    assert.equal(listed[0]?.eventId, 'e519');
    assert.equal(listed[0]?.body.length, 20_000);
  });
});
