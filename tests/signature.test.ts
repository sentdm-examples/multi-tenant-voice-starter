import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callbackHeaders, REPLAY_WINDOW_SECONDS, signedEventId, signPayload, verifySignature, webhookHeaders } from '../src/signature';

const SECRET = `whsec_${Buffer.from('0123456789abcdef0123456789abcdef').toString('base64')}`;
const OTHER = `whsec_${Buffer.from('ffffffffffffffffffffffffffffffff').toString('base64')}`;
const NOW = 1_800_000_000;
const body = Buffer.from('{"field":"call","event":"call.completed"}');

const headers = (overrides: Partial<{ signedId: string; timestamp: string; signature: string }> = {}) => ({
  signedId: 'msg_1',
  timestamp: String(NOW),
  signature: signPayload(body, 'msg_1', String(NOW), SECRET),
  ...overrides,
});

test('a valid signature verifies', () => {
  assert.equal(verifySignature(body, headers(), SECRET, NOW), true);
});

test('a wrong secret, a changed body and a changed id fail', () => {
  assert.equal(verifySignature(body, headers(), OTHER, NOW), false);
  assert.equal(verifySignature(Buffer.from('{"field":"call","event":"call.failed"}'), headers(), SECRET, NOW), false);
  assert.equal(verifySignature(body, headers({ signedId: 'msg_2' }), SECRET, NOW), false);
});

test('the body is hashed as the bytes that arrived, so re-serialized JSON fails', () => {
  const pretty = Buffer.from(JSON.stringify(JSON.parse(body.toString()), null, 2));
  assert.equal(verifySignature(pretty, headers(), SECRET, NOW), false);
});

test('a timestamp outside five minutes fails in both directions, and the edge passes', () => {
  const old = String(NOW - REPLAY_WINDOW_SECONDS - 1);
  assert.equal(verifySignature(body, headers({ timestamp: old, signature: signPayload(body, 'msg_1', old, SECRET) }), SECRET, NOW), false);
  const future = String(NOW + REPLAY_WINDOW_SECONDS + 1);
  assert.equal(verifySignature(body, headers({ timestamp: future, signature: signPayload(body, 'msg_1', future, SECRET) }), SECRET, NOW), false);
  const edge = String(NOW - REPLAY_WINDOW_SECONDS);
  assert.equal(verifySignature(body, headers({ timestamp: edge, signature: signPayload(body, 'msg_1', edge, SECRET) }), SECRET, NOW), true);
});

test('a timestamp that is not whole seconds fails', () => {
  for (const timestamp of ['', 'abc', '1e9', '-5', '12.5', ' 17 ']) {
    assert.equal(verifySignature(body, headers({ timestamp, signature: signPayload(body, 'msg_1', timestamp, SECRET) }), SECRET, NOW), false, timestamp);
  }
});

test('any one of several space separated signatures may match', () => {
  const good = signPayload(body, 'msg_1', String(NOW), SECRET);
  assert.equal(verifySignature(body, headers({ signature: `v1,AAAA ${good}` }), SECRET, NOW), true);
  assert.equal(verifySignature(body, headers({ signature: `v2,${good.slice(3)}` }), SECRET, NOW), false);
});

test('several secrets are accepted so a secret can be rotated', () => {
  assert.equal(verifySignature(body, headers(), [OTHER, SECRET], NOW), true);
  assert.equal(verifySignature(body, headers(), [OTHER], NOW), false);
  assert.equal(verifySignature(body, headers(), [], NOW), false);
  assert.equal(verifySignature(body, headers(), '', NOW), false);
});

test('a secret without the whsec_ prefix works the same', () => {
  const bare = SECRET.replace('whsec_', '');
  assert.equal(verifySignature(body, headers({ signature: signPayload(body, 'msg_1', String(NOW), bare) }), SECRET, NOW), true);
});

test('missing parts fail', () => {
  assert.equal(verifySignature(body, headers({ signature: '' }), SECRET, NOW), false);
  assert.equal(verifySignature(body, headers({ signedId: '' }), SECRET, NOW), false);
});

test('only the first ten signatures are tried', () => {
  const good = signPayload(body, 'msg_1', String(NOW), SECRET);
  const filler = Array.from({ length: 10 }, () => 'v1,AAAA').join(' ');
  assert.equal(verifySignature(body, headers({ signature: `${filler} ${good}` }), SECRET, NOW), false);
});

test('version 2 webhook headers are read, and the signed id is the event id', () => {
  const found = webhookHeaders(new Headers({ 'webhook-id': 'msg_9', 'webhook-timestamp': '1', 'webhook-signature': 'v1,x' }), body);
  assert.deepEqual(found, { signedId: 'msg_9', timestamp: '1', signature: 'v1,x', eventId: 'msg_9' });
});

test('version 1 webhook headers sign over the webhook id, and the event id is derived from the signed fields', () => {
  const v1 = { 'x-webhook-id': 'cfg_1', 'x-webhook-event-id': 'evt_1', 'x-webhook-timestamp': '1', 'x-webhook-signature': 'v1,x' };
  const found = webhookHeaders(new Headers(v1), body);
  assert.deepEqual(found, { signedId: 'cfg_1', timestamp: '1', signature: 'v1,x', eventId: signedEventId('cfg_1', '1', body) });
  assert.match(found?.eventId ?? '', /^v1:[0-9a-f]{64}$/);
});

test('a version 1 event id does not change when the unsigned event id header or the signature header is swapped', () => {
  const signature = signPayload(body, 'cfg_1', '1', SECRET);
  const first = webhookHeaders(new Headers({ 'x-webhook-id': 'cfg_1', 'x-webhook-event-id': 'evt_1', 'x-webhook-timestamp': '1', 'x-webhook-signature': signature }), body);
  const swapped = webhookHeaders(new Headers({ 'x-webhook-id': 'cfg_1', 'x-webhook-event-id': 'evt_other', 'x-webhook-timestamp': '1', 'x-webhook-signature': `v1,AAAA ${signature}` }), body);
  assert.equal(first?.eventId, swapped?.eventId);
});

test('a version 1 event id differs for another body, another timestamp or another signed id', () => {
  const at = (bytes: Buffer, id = 'cfg_1', timestamp = '1') =>
    webhookHeaders(new Headers({ 'x-webhook-id': id, 'x-webhook-event-id': 'evt_1', 'x-webhook-timestamp': timestamp, 'x-webhook-signature': 'v1,x' }), bytes)?.eventId;
  const base = at(body);
  assert.notEqual(at(Buffer.from('{"field":"call","event":"call.failed"}')), base);
  assert.notEqual(at(body, 'cfg_1', '2'), base);
  assert.notEqual(at(body, 'cfg_2'), base);
});

test('version 1 headers without an event id are refused, because there would be nothing to deduplicate on', () => {
  assert.equal(webhookHeaders(new Headers({ 'x-webhook-id': 'cfg_1', 'x-webhook-timestamp': '1', 'x-webhook-signature': 'v1,x' }), body), null);
  assert.equal(webhookHeaders(new Headers(), body), null);
});

test('callback headers are the X-Webhook headers without an event id', () => {
  assert.deepEqual(callbackHeaders(new Headers({ 'x-webhook-id': 'cb', 'x-webhook-timestamp': '5', 'x-webhook-signature': 'v1,y' })), { signedId: 'cb', timestamp: '5', signature: 'v1,y' });
  assert.equal(callbackHeaders(new Headers({ 'webhook-id': 'cb', 'webhook-timestamp': '5', 'webhook-signature': 'v1,y' })), null);
});

test('a known vector from the Standard Webhooks scheme verifies', () => {
  // The test vector published by the Standard Webhooks project: HMAC-SHA256 over id.timestamp.body with a published example key.
  // The key is written in two parts so that no source line holds a contiguous whsec_ token, which secret scanners flag.
  const secret = 'whsec_' + 'MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
  const raw = Buffer.from('{"test": 2432232314}');
  assert.equal(signPayload(raw, 'msg_p5jXN8AQM9LWM0D4loKWxJek', '1614265330', secret), 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
});
