import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CALL_SETUP_SECONDS, countryAllowed, countsAsLive, decide, peerOf, STALE_GRACE_SECONDS, staleAfterSeconds } from '../src/policy';

const limits = { maxConcurrentCalls: 2, allowedCountries: ['US', 'CA'], maxCallSeconds: 3600 };
const us = peerOf('inbound', { kind: 'number', number: '+12125550142' }, undefined);
const gb = peerOf('inbound', { kind: 'number', number: '+442079460123' }, undefined);

test('an inbound call is judged by the caller and an outbound call by the dialed number', () => {
  const caller = { kind: 'number', number: '+442079460123' };
  const callee = { kind: 'number', number: '+12125550142' };
  assert.deepEqual(peerOf('inbound', caller, callee), { kind: 'number', number: '+442079460123', country: 'GB' });
  assert.deepEqual(peerOf('outbound', caller, callee), { kind: 'number', number: '+12125550142', country: 'US' });
});

test('an app user or a room has no country, and a hidden caller is anonymous', () => {
  assert.deepEqual(peerOf('outbound', { kind: 'user', identity: 'a' }, { kind: 'user', identity: 'b' }), { kind: 'internal' });
  assert.deepEqual(peerOf('outbound', undefined, { kind: 'conference', name: 'room' }), { kind: 'internal' });
  assert.deepEqual(peerOf('inbound', { kind: 'anonymous' }, undefined), { kind: 'anonymous' });
  assert.deepEqual(peerOf('inbound', undefined, undefined), { kind: 'anonymous' });
});

test('an allowed list admits listed countries only, and no list admits everyone', () => {
  assert.equal(countryAllowed(['US', 'CA'], us), true);
  assert.equal(countryAllowed(['US', 'CA'], gb), false);
  assert.equal(countryAllowed(null, gb), true);
});

test('with a list set, a hidden caller and a number with no country fail closed', () => {
  assert.equal(countryAllowed(['US'], { kind: 'anonymous' }), false);
  assert.equal(countryAllowed(['US'], peerOf('inbound', { kind: 'number', number: '+15550100000' }, undefined)), false);
  assert.equal(countryAllowed(null, { kind: 'anonymous' }), true);
});

test('with a list set, a call with no phone on the other side passes', () => {
  assert.equal(countryAllowed(['US'], { kind: 'internal' }), true);
});

const base = { suspended: false, limits, peer: us, live: 0, supported: true };

test('a call under the limits is admitted', () => {
  assert.deepEqual(decide(base), { admit: true });
  assert.deepEqual(decide({ ...base, live: 1 }), { admit: true });
});

test('the call at the limit is turned away as busy, and the one before it is not', () => {
  assert.deepEqual(decide({ ...base, live: 2 }), { admit: false, reason: 'concurrent_limit', sentReason: 'busy' });
  assert.deepEqual(decide({ ...base, live: 99 }), { admit: false, reason: 'concurrent_limit', sentReason: 'busy' });
});

test('a country outside the list is declined, and it is checked before the concurrency limit', () => {
  assert.deepEqual(decide({ ...base, peer: gb }), { admit: false, reason: 'country_not_allowed', sentReason: 'declined' });
  assert.deepEqual(decide({ ...base, peer: gb, live: 5 }), { admit: false, reason: 'country_not_allowed', sentReason: 'declined' });
});

test('a suspended tenant takes nothing, whatever else is true', () => {
  assert.deepEqual(decide({ ...base, suspended: true }), { admit: false, reason: 'suspended', sentReason: 'declined' });
  assert.deepEqual(decide({ ...base, suspended: true, peer: gb, live: 9 }), { admit: false, reason: 'suspended', sentReason: 'declined' });
});

test('a call this app cannot route is declined', () => {
  assert.deepEqual(decide({ ...base, supported: false }), { admit: false, reason: 'unsupported', sentReason: 'declined' });
});

test('a call stays live for the tenant call length plus five minutes', () => {
  assert.equal(STALE_GRACE_SECONDS, 300);
  assert.equal(staleAfterSeconds({ maxCallSeconds: 3600 }), 3900);
});

describe('which calls count as live', () => {
  const now = Date.parse('2026-12-20T12:10:00Z');
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();
  const rule = { staleAfterSeconds: 3900, setupSeconds: 120 };

  test('the setup window defaults to two minutes', () => {
    assert.equal(CALL_SETUP_SECONDS, 120);
  });

  test('a call still initiated after the setup window with no activity no longer counts', () => {
    assert.equal(countsAsLive({ status: 'initiated', updatedAt: ago(119) }, now, rule), true);
    assert.equal(countsAsLive({ status: 'initiated', updatedAt: ago(121) }, now, rule), false);
  });

  test('an answered call keeps counting until it is stale, and a finished call never counts', () => {
    assert.equal(countsAsLive({ status: 'answered', updatedAt: ago(3000) }, now, rule), true);
    assert.equal(countsAsLive({ status: 'answered', updatedAt: ago(3901) }, now, rule), false);
    for (const status of ['completed', 'failed', 'rejected'] as const) assert.equal(countsAsLive({ status, updatedAt: ago(1) }, now, rule), false);
  });

  test('the setup window never outlasts the stale limit', () => {
    assert.equal(countsAsLive({ status: 'initiated', updatedAt: ago(70) }, now, { staleAfterSeconds: 60, setupSeconds: 120 }), false);
  });
});
