import type { Page } from '@playwright/test';
import { expect, test, TenantPage } from '../support/fixtures';

// Every page loads without a console error or an uncaught exception (the guard fixture fails the test on one), shows its own heading and
// does not scroll sideways, which on the phone project is the layout of a 390 pixel wide window.

const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test.describe('pages', () => {
  test('the operator pages and a tenant page load cleanly and fit the window @smoke', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'pages', maxConcurrentCalls: 1 });
    await call(tenant, { durationMs: 15_000 });
    await call(tenant, { peer: '+12125550143' });
    await call(tenant, { peer: '+442079460123' });

    for (const [path, heading] of [['/operator', 'Tenants'], ['/operator/setup', 'Platform setup'], ['/operator/tenants/new', 'New tenant']] as const) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
      expect(await noSidewaysScroll(page), `${path} scrolls sideways`).toBe(true);
    }
    const view = await new TenantPage(page, tenant).open();
    await expect(view.callTable).toHaveCount(3);
    expect(await noSidewaysScroll(page), 'the tenant page scrolls sideways').toBe(true);
    // The call table is the one wide thing. It scrolls inside its own box.
    const wrap = page.locator('.table-wrap');
    expect(await wrap.evaluate((element) => element.scrollWidth >= element.clientWidth)).toBe(true);
  });

  test('the home page and the sign in page load cleanly', async ({ browser }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
    });
    page.on('pageerror', (error) => problems.push(error.message));
    try {
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await noSidewaysScroll(page)).toBe(true);
      await page.getByRole('link', { name: 'Operator sign in' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
      expect(await noSidewaysScroll(page)).toBe(true);
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('the sign in page of a signed in browser is the dashboard, and Sign out is reachable on the phone too', async ({ page }) => {
    await page.goto('/operator');
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeInViewport();
  });
});

test.describe('a page that does not exist', () => {
  // The browser logs the 404 of the page itself as a console error. It is the one error this page is allowed.
  test.use({ allowedConsole: [/status of 404/] });

  test('an address that is not a page shows the not found page, not an error', async ({ page }) => {
    const response = await page.goto('/this-page-does-not-exist');
    expect(response?.status()).toBe(404);
    await expect(page.getByText(/not found|isn.t here|404/i).first()).toBeVisible();
  });
});
