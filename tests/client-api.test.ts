import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { api, ApiError } from '../lib/client/api';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function answer(status: number, body: string): void {
  globalThis.fetch = async () => new Response(body, { status, headers: { 'content-type': 'application/json' } });
}

test('a 200 with a body that is not JSON is an error, not an empty object', async () => {
  answer(200, '{"totals":');
  await assert.rejects(() => api('/api/operator/tenants'), /could not be read/);
});

test('a 200 with a JSON body is returned as it is', async () => {
  answer(200, '{"totals":{"tenants":2}}');
  assert.deepEqual(await api('/api/operator/tenants'), { totals: { tenants: 2 } });
});

test('an error status keeps its message when the body is not JSON', async () => {
  answer(500, 'not json');
  await assert.rejects(
    () => api('/api/operator/tenants'),
    (error: unknown) => error instanceof ApiError && error.status === 500,
  );
});
