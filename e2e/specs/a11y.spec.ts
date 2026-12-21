import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, test, TenantPage } from '../support/fixtures';

// A light accessibility check with axe: the pages and states below must have no serious or critical violation. Moderate and minor
// findings are listed in the test output and do not fail the run. No rule is switched off.

test.skip(({ browserName }) => browserName !== 'chromium', 'axe reads the same page on every browser, so it runs on Chromium, on the desktop and the phone layout');

async function check(page: Page, label: string): Promise<void> {
  // A button that fades while it is disabled has a colour part way between two, which is not what a person sees once it settles.
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const blocking = result.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical');
  const minor = result.violations.filter((violation) => !blocking.includes(violation));
  if (minor.length > 0) test.info().annotations.push({ type: `axe minor, ${label}`, description: minor.map((violation) => `${violation.id} (${violation.impact})`).join(', ') });
  expect(
    blocking.map((violation) => ({ rule: violation.id, impact: violation.impact, nodes: violation.nodes.map((node) => node.target.join(' ')).slice(0, 5), help: violation.help })),
    `${label} has serious or critical accessibility violations`,
  ).toEqual([]);
}

test.describe('accessibility', () => {
  test.describe('signed out', () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test('the home page and the sign in form', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await check(page, 'home');
      await page.goto('/operator');
      await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
      await check(page, 'sign in');
    });

    test('the sign in form with an error showing', async ({ page }) => {
      await page.goto('/operator');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect(page.getByText('Enter the operator password.')).toBeVisible();
      await check(page, 'sign in with an error');
    });
  });

  test('the dashboard and Platform setup', async ({ page }) => {
    await page.goto('/operator');
    await expect(page.getByRole('listitem').filter({ hasText: 'Maple Street Dental' })).toBeVisible();
    await check(page, 'dashboard');
    await page.goto('/operator/setup');
    await expect(page.getByRole('heading', { level: 1, name: 'Platform setup' })).toBeVisible();
    await check(page, 'platform setup');
  });

  test('the new tenant form, empty with its errors showing and the created page', async ({ page, request }) => {
    await page.goto('/operator/tenants/new');
    await expect(page.getByRole('heading', { level: 1, name: 'New tenant' })).toBeVisible();
    await check(page, 'new tenant');
    await page.getByRole('button', { name: 'Create tenant' }).click();
    await expect(page.getByText('Use 2 to 40 characters.')).toBeVisible();
    await check(page, 'new tenant with errors');
    await page.getByLabel('Business name').fill(`E2E a11y ${Date.now() % 100000}`);
    await page.getByRole('button', { name: 'Create tenant' }).click();
    await expect(page.getByRole('heading', { name: /is created/ })).toBeVisible({ timeout: 30_000 });
    await check(page, 'tenant created');
    const id = (await page.getByRole('link', { name: 'Open the tenant' }).getAttribute('href'))?.split('/').pop();
    await request.delete(`/api/operator/tenants/${id}`, { data: {} });
  });

  test('a tenant page with calls of every kind, and with a dialog open', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'a11y', maxConcurrentCalls: 1 });
    await call(tenant, { durationMs: 20_000 });
    await call(tenant, { peer: '+12125550143' });
    await call(tenant, { peer: '+442079460123' });
    const view = await new TenantPage(page, tenant).open();
    await expect(view.callTable).toHaveCount(3);
    await check(page, 'tenant page');
    await page.getByRole('button', { name: 'Test the callback' }).click();
    await expect(page.getByText(/Callback test: /)).toBeVisible();
    await check(page, 'tenant page with the callback test shown');
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await check(page, 'delete dialog');
  });

  test('an agent tenant page and the panel for a phone target', async ({ page, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'a11y agent', routing: 'agent' });
    await new TenantPage(page, tenant).open();
    await page.getByLabel('Who to call').selectOption('phone');
    await expect(page.getByLabel('Phone number')).toBeVisible();
    await check(page, 'agent tenant page');
  });
});
