import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSecretBox, secretContext } from '../src/secrets';
import { SECRETS_KEY } from './helpers';

const box = createSecretBox(SECRETS_KEY);

test('a sealed secret opens with the same context', () => {
  const sealed = box.seal('whsec_abc', 'tenant-1|+12125550100');
  assert.notEqual(sealed, 'whsec_abc');
  assert.ok(!sealed.includes('whsec_abc'));
  assert.equal(box.open(sealed, 'tenant-1|+12125550100'), 'whsec_abc');
});

test('the same secret is sealed differently every time', () => {
  assert.notEqual(box.seal('x', 'c'), box.seal('x', 'c'));
});

test('a sealed secret does not open for another tenant or another number', () => {
  const sealed = box.seal('whsec_abc', secretContext({ id: 'tenant-1', number: '+12125550100' }));
  assert.equal(box.open(sealed, secretContext({ id: 'tenant-2', number: '+12125550100' })), null);
  assert.equal(box.open(sealed, secretContext({ id: 'tenant-1', number: '+12125550101' })), null);
});

test('a tampered value, another key and garbage all open to null', () => {
  const sealed = box.seal('whsec_abc', 'c');
  const parts = sealed.split('.');
  parts[3] = Buffer.from('tampered').toString('base64url');
  assert.equal(box.open(parts.join('.'), 'c'), null);
  assert.equal(createSecretBox('another-secrets-key-0123456789-abcdefghijkl').open(sealed, 'c'), null);
  for (const junk of ['', 'v1', 'v2.a.b.c', 'v1.a.b', 'v1.a.b.c.d', 'not a value']) assert.equal(box.open(junk, 'c'), null, junk);
});
