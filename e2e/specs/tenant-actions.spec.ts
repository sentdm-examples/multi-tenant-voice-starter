import type { Page } from '@playwright/test';
import { expect, test, TenantPage } from '../support/fixtures';
import { mockState } from '../support/mock';

// The actions on the tenant page. Each one is confirmed in a dialog where it can hurt, and each changes what the mock of Sent holds.

const confirmIn = (page: Page, label: string) => page.getByRole('dialog').getByRole('button', { name: label, exact: true }).click();

test.describe('callback check, refresh and reconcile', () => {
  test('Test the callback posts a signed question through Sent and says ok, and Refresh from Sent reads the number again @smoke', async ({ page, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'test callback' });
    await new TenantPage(page, tenant).open();
    await page.getByRole('button', { name: 'Test the callback' }).click();
    await expect(page.getByText('Callback test: ok.')).toBeVisible();
    await expect(page.getByText('Sent posted a signed test question to this app and the answer was valid.')).toBeVisible();
    await page.getByRole('button', { name: 'Refresh from Sent' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Read the number and the agent from Sent again.' })).toBeVisible();
    await expect(page.getByText('Callback test: ok.')).toHaveCount(0);
  });

  test('the test question writes no call and uses no slot, even at the limit', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'test at limit', maxConcurrentCalls: 1 });
    await call(tenant, { durationMs: 5000 });
    const view = await new TenantPage(page, tenant).open();
    await expect(view.liveTile).toHaveText('1 of 1');
    await expect(view.callTable).toHaveCount(1);
    await page.getByRole('button', { name: 'Test the callback' }).click();
    // The tenant is at its limit, so the test question is turned away. That is a valid answer, and the call table does not change.
    await expect(page.getByText(/Callback test: /)).toBeVisible();
    await expect(view.callTable).toHaveCount(1);
  });
});

test.describe('suspend and resume', () => {
  // Testing the callback of a suspended tenant is refused with a 409, which the browser logs. It is the one error this page is allowed.
  test.use({ allowedConsole: [/status of 409/] });

  test('Suspend turns the number off at Sent and calls away, Resume lets them through again @smoke', async ({ page, request, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'suspend', maxConcurrentCalls: 2 });
    const view = await new TenantPage(page, tenant).open();

    await page.getByRole('button', { name: 'Suspend', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: `Suspend ${tenant.name}?` })).toBeVisible();
    // Cancel changes nothing.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Suspended', { exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: 'Suspend', exact: true }).click();
    await confirmIn(page, 'Suspend');
    await expect(page.getByText('The tenant is suspended.')).toBeVisible();
    await expect(page.getByText('Suspended', { exact: true })).toBeVisible();
    await expect(page.getByText('Needs attention')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
    expect((await mockState(request)).numbers.find((entry) => entry.number === tenant.number)?.status).toBe('INACTIVE');

    // Sent turns a call to a number that is off away before it asks this app anything.
    expect((await call(tenant, { peer: '+12125550144', durationMs: 1000 })).outcome).toBe('number_off');
    await expect(view.rows('turned away by this app or by the person dialed')).toHaveCount(1, { timeout: 10_000 });
    await expect(page.getByRole('button', { name: 'Test the callback' })).toBeEnabled();
    await page.getByRole('button', { name: 'Test the callback' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'This tenant is suspended' })).toBeVisible();

    await page.goto('/operator');
    await expect(page.getByRole('listitem').filter({ hasText: tenant.name })).toContainText('Suspended');
    await page.getByRole('link', { name: `Open ${tenant.name}` }).click();

    await page.getByRole('button', { name: 'Resume' }).click();
    await expect(page.getByText('The tenant takes calls again.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Suspend', exact: true })).toBeVisible();
    expect((await mockState(request)).numbers.find((entry) => entry.number === tenant.number)?.status).toBe('ACTIVE');
    expect((await call(tenant, { peer: '+12125550145', durationMs: 1000 })).outcome).toBe('connected');
  });
});

test.describe('callback secret', () => {
  test('Rotate asks first, then a call and the test still pass with the new secret', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'rotate' });
    await new TenantPage(page, tenant).open();
    await page.getByRole('button', { name: 'Rotate callback secret' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Rotate the callback secret?' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('The secret was rotated.')).toHaveCount(0);

    await page.getByRole('button', { name: 'Rotate callback secret' }).click();
    await confirmIn(page, 'Rotate secret');
    await expect(page.getByText('The secret was rotated.')).toBeVisible();
    await page.getByRole('button', { name: 'Test the callback' }).click();
    await expect(page.getByText('Callback test: ok.')).toBeVisible();
    // A question signed with the new secret is accepted, so the app stored it.
    expect((await call(tenant, { durationMs: 1000 })).outcome).toBe('connected');
    // The secret is never shown.
    await expect(page.getByText(/whsec_/)).toHaveCount(0);
  });
});

test.describe('limits', () => {
  test('each limit is checked before saving, then Save limits stores them and the page and a reload agree', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'limits', maxConcurrentCalls: 1, allowedCountries: ['US'] });
    const view = await new TenantPage(page, tenant).open();

    await page.getByLabel('Max concurrent calls').fill('0');
    await page.getByLabel('Allowed countries').fill('USA');
    await page.getByLabel('Max call length in seconds').fill('10');
    await page.getByRole('button', { name: 'Save limits' }).click();
    await expect(page.getByText('Use a whole number from 1 to 50.')).toBeVisible();
    await expect(page.getByText('Use two letter country codes such as US, CA, or leave it empty for every country.')).toBeVisible();
    await expect(page.getByText('Use a whole number of seconds from 60 to 14400.')).toBeVisible();
    await expect(page.getByLabel('Max concurrent calls')).toBeFocused();
    await page.getByLabel('Max concurrent calls').fill('51');
    await page.getByRole('button', { name: 'Save limits' }).click();
    await expect(page.getByText('Use a whole number from 1 to 50.')).toBeVisible();

    await page.getByLabel('Max concurrent calls').fill('3');
    await page.getByLabel('Allowed countries').fill('US, GB');
    await page.getByLabel('Max call length in seconds').fill('600');
    await page.getByRole('button', { name: 'Save limits' }).click();
    await expect(page.getByText('Saved. The next call question uses the new limits.')).toBeVisible();
    await expect(view.liveTile).toHaveText('0 of 3');
    await expect(page.locator('.stat', { hasText: 'Allowed countries' })).toContainText('US, GB');
    await expect(page.locator('.stat', { hasText: 'Max call length' })).toContainText('10 min 0 s');
    await expect(page.locator('.stat', { hasText: 'Limits at Sent' })).toContainText('Not used');

    // The next question uses them: a caller from Great Britain is now allowed, and three calls fit.
    expect((await call(tenant, { peer: '+442079460123', durationMs: 3000 })).outcome).toBe('connected');
    expect((await call(tenant, { peer: '+12125550142', durationMs: 3000 })).outcome).toBe('connected');
    expect((await call(tenant, { peer: '+12125550143', durationMs: 3000 })).outcome).toBe('connected');
    expect(await call(tenant, { peer: '+12125550144', durationMs: 3000 })).toMatchObject({ outcome: 'rejected', reason: 'busy' });

    await page.reload();
    await expect(page.getByLabel('Max concurrent calls')).toHaveValue('3');
    await expect(page.getByLabel('Allowed countries')).toHaveValue('US, GB');
    await expect(page.getByLabel('Max call length in seconds')).toHaveValue('600');
  });

  test('an empty country list allows every country', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'all countries', maxConcurrentCalls: 2, allowedCountries: ['US'] });
    await new TenantPage(page, tenant).open();
    await page.getByLabel('Allowed countries').fill('');
    await page.getByRole('button', { name: 'Save limits' }).click();
    await expect(page.locator('.stat', { hasText: 'Allowed countries' })).toContainText('Every country');
    expect((await call(tenant, { peer: '+33142685300', durationMs: 1500 })).outcome).toBe('connected');
  });
});

test.describe('delete', () => {
  test('Delete asks first, then removes the tenant here and its profile, agent and number at Sent', async ({ page, request, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'delete', routing: 'agent' });
    await new TenantPage(page, tenant).open();
    expect((await mockState(request)).agents.some((agent) => agent.id === tenant.agentId)).toBe(true);

    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: `Delete ${tenant.name}?` })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    expect((await request.get(`/api/operator/tenants/${tenant.id}`)).status()).toBe(200);

    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await confirmIn(page, 'Delete tenant');
    await page.waitForURL('**/operator');
    await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: tenant.name })).toHaveCount(0);
    expect((await request.get(`/api/operator/tenants/${tenant.id}`)).status()).toBe(404);

    const held = await mockState(request);
    expect(held.agents.some((agent) => agent.id === tenant.agentId)).toBe(false);
    expect(held.numbers.some((entry) => entry.number === tenant.number)).toBe(false);
    await expect(call(tenant, { durationMs: 500 })).rejects.toThrow(/No voice number/);
  });
});
