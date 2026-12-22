import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { OPERATOR_COOKIE, SESSION_MS, createSessionCodec } from '../src/sessions';

const SECRET = 's'.repeat(32);
const NOW = Date.UTC(2026, 0, 5, 12, 0, 0);
const OPERATOR_PASSWORD = 'operator-password-1';
const codec = createSessionCodec(SECRET, OPERATOR_PASSWORD);
const http = new Request('http://localhost/api/x');
const https = new Request('https://platform.example/api/x');

// Turns a Set-Cookie value into the Cookie header a browser would send back.
const header = (setCookie: string) => setCookie.split(';')[0] as string;
const cookieValue = (setCookie: string) => header(setCookie).split('=').slice(1).join('=');

describe('operator cookie', () => {
  test('round trips', () => {
    assert.equal(codec.readOperator(header(codec.operatorCookie(http, NOW)), NOW + 1000), true);
  });

  test('flags on http', () => {
    assert.equal(codec.operatorCookie(http, NOW).split('; ').slice(1).join('; '), `HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}`);
  });

  test('adds Secure on https and behind an https proxy', () => {
    assert.match(codec.operatorCookie(https, NOW), /; Secure$/);
    const proxied = new Request('http://internal/api', { headers: { 'x-forwarded-proto': 'https' } });
    assert.match(codec.operatorCookie(proxied, NOW), /; Secure$/);
    assert.doesNotMatch(codec.operatorCookie(http, NOW), /Secure/);
  });

  test('lasts 12 hours and no longer', () => {
    const cookie = header(codec.operatorCookie(http, NOW));
    assert.equal(codec.readOperator(cookie, NOW + SESSION_MS - 1), true);
    assert.equal(codec.readOperator(cookie, NOW + SESSION_MS), false);
    assert.equal(codec.readOperator(cookie, NOW + SESSION_MS + 1), false);
  });

  test('a tampered expiry or signature is rejected', () => {
    const value = cookieValue(codec.operatorCookie(http, NOW));
    const [expires, signature] = value.split('.') as [string, string];
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=${Number(expires) + 1_000_000}.${signature}`, NOW), false);
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=${expires}.${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`, NOW), false);
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=${expires}.${signature.slice(0, -2)}`, NOW), false);
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=${expires}.`, NOW), false);
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=${expires}`, NOW), false);
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=${expires}.${signature}.extra`, NOW), false);
  });

  test('a cookie issued for another operator password is rejected', () => {
    const rotated = createSessionCodec(SECRET, 'a-different-operator-password');
    assert.equal(rotated.readOperator(header(codec.operatorCookie(http, NOW)), NOW), false);
    assert.equal(rotated.readOperator(header(rotated.operatorCookie(http, NOW)), NOW), true);
  });

  test('a cookie signed with another secret is rejected', () => {
    const other = createSessionCodec('o'.repeat(32), OPERATOR_PASSWORD);
    assert.equal(codec.readOperator(header(other.operatorCookie(http, NOW)), NOW), false);
  });

  test('missing, empty and garbage headers read as signed out', () => {
    for (const value of [undefined, null, '', 'a=b', `${OPERATOR_COOKIE}=`, `${OPERATOR_COOKIE}=garbage`, `${OPERATOR_COOKIE}=..`, `${OPERATOR_COOKIE}=abc.def`]) {
      assert.equal(codec.readOperator(value, NOW), false, String(value));
    }
  });

  test('is found among other cookies', () => {
    const cookie = header(codec.operatorCookie(http, NOW));
    assert.equal(codec.readOperator(`theme=dark; ${cookie}; other=1`, NOW), true);
    assert.equal(codec.readOperator(`x_${cookie}`, NOW), false);
  });

  test('a non numeric or far future expiry is rejected', () => {
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=NaN.x`, NOW), false);
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=-5.x`, NOW), false);
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=1e99.x`, NOW), false);
  });

  test('the clear variant expires at once', () => {
    assert.equal(codec.clearOperatorCookie(http), `${OPERATOR_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    assert.match(codec.clearOperatorCookie(https), /Max-Age=0; Secure$/);
    assert.equal(codec.readOperator(header(codec.clearOperatorCookie(http)), NOW), false);
  });
});

