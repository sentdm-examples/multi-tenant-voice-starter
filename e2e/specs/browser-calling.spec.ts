import { chromium } from '@playwright/test';
import type { Page } from '@playwright/test';
import { expect, test, TenantPage } from '../support/fixtures';
import { APP_URL, STORAGE_STATE } from '../env';

// The panel "Call from the browser". Offline it cannot register: the voice client sends its token to Sent's own servers, which the mock
// does not stand in for. The suite answers that one request itself, with the 401 the client got from api.sent.dm on 2026-12-17, so
// nothing leaves the machine, and checks what the panel says. A real registration and a real call need a real account (see
// docs/manual-test-plan.md).

const panel = (page: Page) => page.getByRole('region', { name: 'Call from the browser' });

test.describe('the panel renders and explains itself', () => {
  test('it shows the steps, the notification and microphone notes, and nothing can be called before registering @smoke', async ({ page, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'panel' });
    await new TenantPage(page, tenant).open();
    const box = panel(page);
    await expect(box.getByRole('heading', { name: 'Call from the browser' })).toBeVisible();
    await expect(box.getByText('Register this tab.')).toBeVisible();
    await expect(box.getByText('The browser asks for permission to show notifications.').first()).toBeVisible();
    await expect(box.getByText('The browser asks for the microphone.')).toBeVisible();
    await expect(box.getByText('Use headphones if two tabs call each other.')).toBeVisible();
    await expect(box.getByText('Not registered.', { exact: true })).toBeVisible();
    await expect(box.getByText('No call in progress.')).toBeVisible();
    await expect(box.getByRole('button', { name: 'Register this tab' })).toBeEnabled();
    await expect(box.getByRole('button', { name: 'Call', exact: true })).toBeDisabled();
    await expect(box.getByRole('button', { name: 'Hang up' })).toBeDisabled();
    await expect(box.getByRole('button', { name: 'Sign off' })).toHaveCount(0);
    // The page may use the microphone and nothing else of the device.
    const headers = (await page.request.get(page.url())).headers();
    expect(headers['permissions-policy']).toBe('camera=(), microphone=(self), geolocation=()');
  });

  test('the target changes the hint, and a phone target asks for a number', async ({ page, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'panel target' });
    await new TenantPage(page, tenant).open();
    const box = panel(page);
    const target = box.getByLabel('Who to call');
    await expect(box.getByText('Rings the other tab, which has to be registered as Browser line B. That tab shows an Answer button.')).toBeVisible();
    await expect(box.getByLabel('Phone number')).toHaveCount(0);

    await target.selectOption('phone');
    await expect(box.getByText('Rings a real phone from this tenant\u2019s number. Use a phone you hold.')).toBeVisible();
    await expect(box.getByLabel('Phone number')).toBeVisible();
    await expect(box.getByText("E.164 format. A country outside this tenant's list is turned away by this app before anything rings.")).toBeVisible();

    await target.selectOption('own');
    await expect(box.getByText('Calls this tenant\u2019s own number through the phone network, as an outside caller would, so it is billed on both legs.')).toBeVisible();
    await expect(box.getByLabel('Phone number')).toHaveCount(0);

    await target.selectOption('line');
    await expect(box.getByText('Rings the other tab, which has to be registered as Browser line B.')).toBeVisible();
  });

  test('the line name decides the partner line the hint names', async ({ page, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'panel line' });
    await new TenantPage(page, tenant).open();
    const box = panel(page);
    const line = box.getByLabel('Name of this tab');
    await expect(line.locator('option')).toHaveText(['Browser line A', 'Browser line B', 'Browser line C', 'Browser line D']);
    for (const [name, partner] of [['b', 'A'], ['c', 'D'], ['d', 'C'], ['a', 'B']] as const) {
      await line.selectOption(name);
      await expect(box.getByText(`Rings the other tab, which has to be registered as Browser line ${partner}.`)).toBeVisible();
      await expect(box.getByRole('option', { name: new RegExp(`The other browser tab, Browser line ${partner}`) })).toHaveCount(1);
    }
  });

  test('a suspended tenant cannot register and the panel says why', async ({ page, request, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'panel suspended' });
    expect((await request.post(`/api/operator/tenants/${tenant.id}/suspend`, { data: {} })).ok()).toBe(true);
    await new TenantPage(page, tenant).open();
    await expect(panel(page).getByText('This tenant needs a number and has to be active before it can place calls.')).toBeVisible();
    await expect(panel(page).getByRole('button', { name: 'Register this tab' })).toBeDisabled();
  });
});

test.describe('registering against the offline demo', () => {
  test.skip(({ browserName, isMobile }) => browserName !== 'chromium' || isMobile, 'notification permission and the voice client are driven in Chromium');
  test.use({ allowExternal: true, allowedConsole: [/status of 401/] });

  test('ends with TOKEN_INVALID and says why, after one request that carries only the mock token, and the line name unlocks again', async ({ page, context, external, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'panel register' });
    await context.grantPermissions(['notifications'], { origin: APP_URL });
    const seen: { url: string; authorization: string | undefined; apiKey: string | undefined; body: string | null }[] = [];
    // Held for a moment, so the panel can be read while it registers. Then the suite's own 401 answers it.
    await context.route('https://api.sent.dm/**', async (route) => {
      const request = route.request();
      seen.push({ url: request.url(), authorization: request.headers().authorization, apiKey: request.headers()['x-api-key'], body: request.postData() });
      await new Promise((resolve) => setTimeout(resolve, 700));
      await route.fallback();
    });
    await new TenantPage(page, tenant).open();
    const box = panel(page);
    await box.getByLabel('Name of this tab').selectOption('c');
    await box.getByRole('button', { name: 'Register this tab' }).click();

    await expect(box.getByRole('button', { name: 'Registering' })).toBeDisabled();
    // The name can be changed only while the tab is not registering or registered.
    await expect(box.getByLabel('Name of this tab')).toBeDisabled();
    await expect(box.getByText(`Registering as op-${tenant.id}-c.`)).toBeVisible();

    const log = box.getByRole('list', { name: 'Call events' });
    await expect(log).toContainText('Could not register: TOKEN_INVALID.', { timeout: 20_000 });
    await expect(log).toContainText('The token provider returned an invalid voice token.');
    await expect(log).toContainText('In the offline demo this is expected');
    await expect(box.getByText('Not registered.', { exact: true })).toBeVisible();
    await expect(box.getByRole('button', { name: 'Register this tab' })).toBeEnabled();
    await expect(box.getByLabel('Name of this tab')).toBeEnabled();
    await expect(box.getByRole('button', { name: 'Call', exact: true })).toBeDisabled();

    // Exactly one request left the page for a host that is not this machine, and it carries the mock's token and nothing of the key.
    expect(external).toEqual(['POST https://api.sent.dm/v3/voice/tokens/exchange']);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.authorization).toMatch(/^Bearer vt_mock_/);
    expect(seen[0]?.apiKey).toBeUndefined();
    expect(`${seen[0]?.body ?? ''}${seen[0]?.authorization ?? ''}`).not.toContain('mock-api-key');
  });

  test('a browser that blocks notifications is told so, and nothing is sent', async ({ makeTenant, browserName }) => {
    expect(browserName).toBe('chromium');
    // A browser of its own, so the permission can be set for its one context through the browser's own protocol, as a person does in
    // the site settings. The test asserts the state before it clicks.
    const shell = await chromium.launch({ channel: 'chromium' });
    const context = await shell.newContext({ storageState: STORAGE_STATE, baseURL: APP_URL });
    const control = await shell.newBrowserCDPSession();
    const { browserContextIds } = await control.send('Target.getBrowserContexts');
    await control.send('Browser.setPermission', { origin: APP_URL, permission: { name: 'notifications' }, setting: 'denied', browserContextId: browserContextIds[0] });
    const tenant = await makeTenant({ tag: 'panel blocked' });
    const requests: string[] = [];
    await context.route((url) => url.hostname !== '127.0.0.1', async (route) => {
      requests.push(route.request().url());
      await route.abort();
    });
    try {
      const page = await context.newPage();
      await new TenantPage(page, tenant).open();
      expect(await page.evaluate(() => Notification.permission)).toBe('denied');
      await panel(page).getByRole('button', { name: 'Register this tab' }).click();
      await expect(panel(page).getByRole('list', { name: 'Call events' })).toContainText('Notifications are blocked for this site. Allow them in the browser\u2019s site settings, then register again.');
      await expect(panel(page).getByRole('button', { name: 'Register this tab' })).toBeEnabled();
      expect(requests).toEqual([]);
    } finally {
      await context.close();
      await shell.close();
    }
  });
});
