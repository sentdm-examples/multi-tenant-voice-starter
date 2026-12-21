import { expect, test, TenantPage } from '../support/fixtures';
import { OPERATOR_PASSWORD } from '../env';
import { uniqueName } from '../support/operator';

// A short smoke subset for Firefox, WebKit and WebKit with an iPhone 13 profile. It runs only in those projects (the Chrome projects
// ignore this file) and has no retries: a failure is a failure. It does not touch the browser call panel, which needs the voice
// client, a microphone and a notification permission that these engines cannot fake the way Chromium does.
// WebKit with an iPhone viewport approximates Safari on iOS. It is not a real iPhone.

// Firefox prints this warning for a script that Playwright itself runs in the page ("debugger eval code"), not for one of the app. It is the
// only console message allowed, and the same fixture still fails the test on any other warning, error or page error.
test.use({ allowedConsole: [/Layout was forced before the page was fully loaded/] });

test.describe('smoke: sign in, create, admit, turn away, suspend and resume', () => {
  test('sign in through the form, then create a tenant through the form', async ({ page, context, request }) => {
    await context.clearCookies();
    await page.goto('/operator');
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    await page.getByLabel('Password', { exact: true }).fill(OPERATOR_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();

    const name = uniqueName('smoke form');
    await page.goto('/operator/tenants/new');
    await page.getByLabel('Business name').fill(name);
    await page.getByRole('radio', { name: /^This app/ }).check();
    await page.getByRole('textbox', { name: /^Front desk number/ }).fill('+13125550199');
    await page.getByLabel('Max concurrent calls').fill('1');
    await page.getByLabel('Allowed countries').fill('US');
    await page.getByLabel('Area code for a new number, optional').fill('312');
    await page.getByRole('button', { name: 'Create tenant' }).click();
    await expect(page.getByRole('heading', { name: `${name} is created` })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('decided by this app, with at most 1 at once')).toBeVisible();
    await page.getByRole('link', { name: 'Open the tenant' }).click();
    const id = page.url().split('/').pop() as string;
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    await request.delete(`/api/operator/tenants/${id}`, { data: {} });
  });

  test('a simulated call is admitted and a second one at the limit is turned away with its reason', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'smoke calls', maxConcurrentCalls: 1 });
    const view = await new TenantPage(page, tenant).open();
    expect((await call(tenant, { peer: '+14155550142', durationMs: 8000 })).outcome).toBe('connected');
    await expect(view.liveTile).toHaveText('1 of 1');
    expect((await call(tenant, { peer: '+14155550143', durationMs: 1000 })).outcome).toBe('rejected');
    const busy = view.rows('+1415***0143');
    await expect(busy).toContainText('Turned away at the concurrent call limit.');
    await expect(view.rows('+1415***0142')).toContainText('Counts against the limit');
  });

  test('suspend turns calls away and resume lets them through again', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'smoke suspend', maxConcurrentCalls: 2 });
    await new TenantPage(page, tenant).open();
    await page.getByRole('button', { name: 'Suspend', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Suspend', exact: true }).click();
    await expect(page.getByText('The tenant is suspended.')).toBeVisible();
    expect((await call(tenant, { peer: '+14155550144', durationMs: 1000 })).outcome).toBe('number_off');
    await page.getByRole('button', { name: 'Resume' }).click();
    await expect(page.getByText('The tenant takes calls again.')).toBeVisible();
    expect((await call(tenant, { peer: '+14155550145', durationMs: 1000 })).outcome).toBe('connected');
  });
});
