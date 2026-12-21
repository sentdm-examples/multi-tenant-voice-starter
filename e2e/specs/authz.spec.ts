import { type APIRequestContext, type APIResponse, expect, test } from '@playwright/test';
import { APP_URL, STORAGE_STATE } from '../env';
import { createTenant, deleteTenant } from '../support/operator';

// Route authorization: what a browser and an API client without the operator cookie can reach, what a forged cookie gets, and how writes
// are protected against another site (Origin) and against the wrong content type.

const anonymous = { storageState: { cookies: [], origins: [] } };

test.describe('without the operator cookie', () => {
  test.use(anonymous);

  for (const path of ['/operator/setup', '/operator/tenants/new', '/operator/tenants/some-id']) {
    test(`the page ${path} sends the browser to the sign in form and shows no tenant data @smoke`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(/\/operator$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
      await expect(page.getByLabel('Password', { exact: true })).toBeVisible();
      const text = (await page.locator('body').textContent()) ?? '';
      for (const name of ['Maple Street Dental', 'Lakeside Fitness', 'Harbor Realty']) expect(text).not.toContain(name);
    });
  }

  test('the operator page itself shows only the sign in form', async ({ page }) => {
    await page.goto('/operator');
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    expect((await page.locator('body').textContent()) ?? '').not.toContain('Maple Street Dental');
  });
});

// Every protected endpoint of the operator API, with the method it takes.
const PROTECTED: [string, string][] = [
  ['GET', '/api/operator/setup'],
  ['POST', '/api/operator/setup/refresh'],
  ['GET', '/api/operator/unattributed'],
  ['GET', '/api/operator/tenants'],
  ['POST', '/api/operator/tenants'],
  ['GET', '/api/operator/tenants/some-id'],
  ['PATCH', '/api/operator/tenants/some-id'],
  ['DELETE', '/api/operator/tenants/some-id'],
  ['GET', '/api/operator/tenants/some-id/calls'],
  ['POST', '/api/operator/tenants/some-id/retry'],
  ['POST', '/api/operator/tenants/some-id/refresh'],
  ['POST', '/api/operator/tenants/some-id/reconcile'],
  ['POST', '/api/operator/tenants/some-id/suspend'],
  ['POST', '/api/operator/tenants/some-id/resume'],
  ['POST', '/api/operator/tenants/some-id/rotate-callback-secret'],
  ['POST', '/api/operator/tenants/some-id/test-callback'],
  ['POST', '/api/operator/tenants/some-id/voice-token'],
];

test.describe('the API without the operator cookie', () => {
  test.use(anonymous);

  test('every protected endpoint answers 401 with a JSON error and no data', async ({ request, browserName, isMobile }) => {
    test.skip(browserName !== 'chromium' || isMobile, 'an API check that does not depend on the browser, run once');
    for (const [method, path] of PROTECTED) {
      const response = await request.fetch(path, { method, data: method === 'GET' ? undefined : {} });
      expect(response.status(), `${method} ${path}`).toBe(401);
      expect(response.headers()['content-type']).toContain('application/json');
      expect(await response.json()).toEqual({ error: 'Sign in as the operator to continue.' });
      expect(response.headers()['set-cookie']).toBeUndefined();
    }
  });

  test('the public endpoints answer, and say nothing about tenants', async ({ request }) => {
    const session = await request.get('/api/operator/session');
    expect(await session.json()).toEqual({ signedIn: false });
    const config = (await (await request.get('/api/config')).json()) as Record<string, unknown>;
    expect(Object.keys(config).sort()).toEqual(['accountCallCap', 'callbackUrl', 'defaults', 'platformName', 'sandbox']);
    expect((await request.get('/healthz')).ok()).toBe(true);
    expect((await request.get('/api/nothing-here')).status()).toBe(404);
  });

  test('a forged, empty or expired cookie is no better than none', async ({ request, browserName, isMobile }) => {
    test.skip(browserName !== 'chromium' || isMobile, 'an API check that does not depend on the browser, run once');
    const cookies = [
      'operator_session=',
      'operator_session=garbage',
      'operator_session=9999999999999.AAAA',
      'operator_session=1.AAAA',
      'operator_session=9999999999999.AAAA.AAAA',
      'operator_session=9999999999999',
      'other=1; operator_session=9999999999999.forged',
    ];
    for (const cookie of cookies) {
      const response = await request.get('/api/operator/tenants', { headers: { cookie } });
      expect(response.status(), cookie).toBe(401);
    }
    const page = await request.get('/operator/setup', { headers: { cookie: 'operator_session=9999999999999.forged' }, maxRedirects: 0 });
    expect([302, 303, 307, 308]).toContain(page.status());
    expect(page.headers().location).toContain('/operator');
  });

  test('the voice callback and the webhook refuse an unsigned request without saying which numbers exist', async ({ request, browserName, isMobile }) => {
    test.skip(browserName !== 'chromium' || isMobile, 'an API check that does not depend on the browser, run once');
    const question = { type: 'call.request', version: '1', callId: 'call_1', number: '+12125550100', direction: 'inbound' };
    const unsigned = await request.post('/voice/callback', { data: question });
    const forged = await request.post('/voice/callback', {
      data: question,
      headers: { 'x-webhook-id': 'x', 'x-webhook-timestamp': String(Math.floor(Date.now() / 1000)), 'x-webhook-signature': 'v1,AAAA' },
    });
    const unknown = await request.post('/voice/callback', { data: { ...question, number: '+19995550100' }, headers: { 'x-webhook-id': 'x', 'x-webhook-timestamp': String(Math.floor(Date.now() / 1000)), 'x-webhook-signature': 'v1,AAAA' } });
    for (const response of [unsigned, forged, unknown]) expect(response.status()).toBe(401);
    // An unknown number and a bad signature are the same answer, so the answer does not tell which numbers are served here.
    expect(await forged.json()).toEqual(await unknown.json());
    expect((await request.post('/voice/callback', { data: 'not json', headers: { 'content-type': 'application/json' } })).status()).toBe(400);
    expect((await request.get('/voice/callback')).status()).toBe(405);

    const hook = await request.post('/webhooks/sent', { data: { field: 'call', event: 'call.completed', payload: {} } });
    expect(hook.status()).toBe(400);
    const badHook = await request.post('/webhooks/sent', {
      data: { field: 'call', event: 'call.completed', payload: {} },
      headers: { 'webhook-id': 'msg_x', 'webhook-timestamp': String(Math.floor(Date.now() / 1000)), 'webhook-signature': 'v1,AAAA' },
    });
    expect(badHook.status()).toBe(401);
  });

  test('responses carry no server banner, are not cached and forbid framing and sniffing', async ({ request }) => {
    const api = await request.get('/api/operator/session');
    expect(api.headers()['cache-control']).toContain('no-store');
    expect(api.headers()['x-powered-by']).toBeUndefined();
    const page = await request.get('/operator');
    expect(page.headers()['x-frame-options']).toBe('DENY');
    expect(page.headers()['x-content-type-options']).toBe('nosniff');
    expect(page.headers()['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(page.headers()['permissions-policy']).toContain('camera=()');
  });
});

test.describe('writes with the operator cookie', () => {
  test.use({ storageState: STORAGE_STATE });

  const post = (request: APIRequestContext, path: string, headers: Record<string, string>, method = 'POST'): Promise<APIResponse> => request.fetch(path, { method, data: {}, headers });

  test('a write that names another site as its origin is refused and changes nothing, one from this site goes through', async ({ request, browserName, isMobile }) => {
    test.skip(browserName !== 'chromium' || isMobile, 'an API check that does not depend on the browser, run once');
    const tenant = await createTenant(request, { tag: 'csrf' });
    try {
      const path = `/api/operator/tenants/${tenant.id}`;
      for (const origin of ['https://evil.example', 'null', 'http://127.0.0.1:1', 'not a url']) {
        for (const [method, suffix] of [['POST', '/suspend'], ['POST', '/rotate-callback-secret'], ['PATCH', ''], ['DELETE', ''], ['POST', '/reconcile']] as const) {
          const response = await post(request, path + suffix, { origin }, method);
          expect(response.status(), `${method} ${suffix} from ${origin}`).toBe(403);
          expect(await response.json()).toEqual({ error: 'The request came from another site.' });
        }
      }
      const created = await post(request, '/api/operator/tenants', { origin: 'https://evil.example' });
      expect(created.status()).toBe(403);
      const login = await post(request, '/api/operator/login', { origin: 'https://evil.example' });
      expect(login.status()).toBe(403);

      const after = (await (await request.get(path)).json()) as { suspended: boolean };
      expect(after.suspended).toBe(false);
      expect((await post(request, `${path}/suspend`, { origin: APP_URL })).status()).toBe(200);
      expect(((await (await request.get(path)).json()) as { suspended: boolean }).suspended).toBe(true);
      expect((await post(request, `${path}/resume`, {})).status()).toBe(200);
    } finally {
      await deleteTenant(request, tenant.id);
    }
  });

  test('a write must be application/json, so a plain form post from another site cannot reach it', async ({ request, browserName, isMobile }) => {
    test.skip(browserName !== 'chromium' || isMobile, 'an API check that does not depend on the browser, run once');
    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      const response = await request.fetch('/api/operator/tenants', { method: 'POST', data: 'name=x', headers: { 'content-type': contentType } });
      expect(response.status(), contentType).toBe(415);
    }
    const noType = await request.fetch('/api/operator/tenants/some-id/suspend', { method: 'POST', headers: { 'content-type': '' } });
    expect(noType.status()).toBe(415);
  });

  test('bad input is a 4xx with a reason, never a 500', async ({ request, browserName, isMobile }) => {
    test.skip(browserName !== 'chromium' || isMobile, 'an API check that does not depend on the browser, run once');
    const broken = await request.fetch('/api/operator/tenants', { method: 'POST', data: '{not json', headers: { 'content-type': 'application/json' } });
    expect(broken.status()).toBe(400);
    for (const body of [{}, { name: 'x' }, { name: 'Ok Name', routing: 'nope' }, { name: 'Ok Name', routing: 'callback' }, { name: 'Ok Name', routing: 'agent', maxConcurrentCalls: 999 }, { name: 'Ok Name', routing: 'agent', allowedCountries: ['USA'] }, { name: 'y'.repeat(300), routing: 'agent' }]) {
      const response = await request.post('/api/operator/tenants', { data: body });
      expect(response.status(), JSON.stringify(body).slice(0, 80)).toBe(400);
      expect(typeof ((await response.json()) as { error: string }).error).toBe('string');
    }
    expect((await request.get('/api/operator/tenants/does-not-exist')).status()).toBe(404);
    expect((await request.post('/api/operator/tenants/does-not-exist/suspend', { data: {} })).status()).toBe(404);
    // A broken percent escape is the caller's mistake: 400, not the 500 Next.js answers by itself.
    expect((await request.get('/api/operator/tenants/%E0%A4%A')).status()).toBe(400);
    expect((await request.get('/operator/tenants/%E0%A4%A')).status()).toBe(400);
    expect((await request.post('/api/operator/tenants', { data: 'x'.repeat(200_000), headers: { 'content-type': 'application/json' } })).status()).toBe(413);
  });

  test('the voice token route mints for a known line only and never returns the key', async ({ request, browserName, isMobile }) => {
    test.skip(browserName !== 'chromium' || isMobile, 'an API check that does not depend on the browser, run once');
    const tenant = await createTenant(request, { tag: 'token' });
    try {
      const path = `/api/operator/tenants/${tenant.id}/voice-token`;
      const good = await request.post(path, { data: { line: 'b' } });
      expect(good.status()).toBe(200);
      expect(good.headers()['cache-control']).toContain('no-store');
      expect(good.headers()['x-voice-identity']).toBe(`op-${tenant.id}-b`);
      expect(good.headers()['x-voice-number']).toBe(tenant.number);
      const token = await good.text();
      expect(token).toMatch(/^vt_mock_/);
      expect(token).not.toContain('mock-api-key');
      for (const line of ['z', 'ab', 7, null]) expect((await request.post(path, { data: { line } })).status(), String(line)).toBe(400);
      expect((await request.post(path, { data: { line: 'a' }, headers: { origin: 'https://evil.example' } })).status()).toBe(403);
    } finally {
      await deleteTenant(request, tenant.id);
    }
  });
});
