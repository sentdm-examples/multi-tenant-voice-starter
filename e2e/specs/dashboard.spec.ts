import type { Page } from '@playwright/test';
import { expect, test, TenantPage } from '../support/fixtures';

// The three tenants that `npm run demo` creates are read here and never changed: the specs that place calls make their own tenants.

const row = (page: Page, name: string) => page.getByRole('listitem').filter({ hasText: name });

test.describe('dashboard', () => {
  test('lists the demo tenants with their limits, status and 30 day usage @smoke', async ({ page }) => {
    await page.goto('/operator');
    await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Platform setup: 4 of 4 done' })).toBeVisible();

    const maple = row(page, 'Maple Street Dental');
    await expect(maple).toContainText('voice agent');
    await expect(maple).toContainText('Countries: US, CA');
    await expect(maple).toContainText('Ready');
    await expect(maple).toContainText('3 calls');
    await expect(maple).toContainText('1 turned away');
    await expect(maple).toContainText(/of 2 live/);

    const lakeside = row(page, 'Lakeside Fitness');
    await expect(lakeside).toContainText('answered by this app');
    await expect(lakeside).toContainText('Countries: US');
    await expect(lakeside).toContainText('2 turned away');
    await expect(lakeside).toContainText(/of 1 live/);

    const harbor = row(page, 'Harbor Realty');
    await expect(harbor).toContainText('Countries: US, GB');
    await expect(harbor).toContainText('3 calls');
    await expect(harbor).toContainText('2 turned away');
    await expect(harbor).toContainText(/of 3 live/);
  });

  test('the overview adds up the tenants and says whether their limits fit the account cap', async ({ page }) => {
    await page.goto('/operator');
    const overview = page.getByRole('region', { name: 'Overview' });
    await expect(overview.locator('.stat', { hasText: 'Tenants' }).first()).toContainText(/\d+/);
    await expect(overview.getByText(/Tenant limits add up to \d+ concurrent calls\. The Sent account allows 50 at once\./)).toBeVisible();
    await expect(overview.getByText('Every tenant can use its full limit at the same time.')).toBeVisible();
  });

  test('Maple Street Dental: the agent limit turned the third caller away, and Sent says so', async ({ page }) => {
    await page.goto('/operator');
    await page.getByRole('link', { name: 'Open Maple Street Dental' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Maple Street Dental' })).toBeVisible();
    await expect(page.getByText('Sent holds these limits on the agent.')).toBeVisible();
    await expect(page.getByText('In sync')).toBeVisible();
    const refused = page.locator('table.table tbody tr').filter({ hasText: 'Sent turned the call away at the limit' });
    await expect(refused).toHaveCount(1);
    await expect(refused).toContainText('Agent');
    await expect(refused).toContainText('Failed');
    // Sent decided it, so this app has no decision time for it.
    await expect(refused).not.toContainText('decided in');
  });

  test('Lakeside Fitness: the busy call and the call from another country have their own reasons', async ({ page }) => {
    await page.goto('/operator');
    await page.getByRole('link', { name: 'Open Lakeside Fitness' }).click();
    const tenant = new TenantPage(page, { id: '', name: 'Lakeside Fitness' });
    await expect(tenant.callTable).toHaveCount(3);
    const busy = tenant.rows('concurrent call limit');
    await expect(busy).toHaveCount(1);
    await expect(busy).toContainText('+1312***0143 (US), inbound');
    await expect(busy).toContainText('Turned away');
    const foreign = tenant.rows("the other party's country is not in the allowed list");
    await expect(foreign).toHaveCount(1);
    await expect(foreign).toContainText('+4420****0123 (GB), inbound');
    // Every call this app decided shows how long the decision took.
    for (const call of await tenant.callTable.all()) await expect(call).toContainText(/decided in \d+ ms/);
  });

  test('Harbor Realty: the caller from Paris and the hidden caller are declined, the London buyer is answered', async ({ page }) => {
    await page.goto('/operator');
    await page.getByRole('link', { name: 'Open Harbor Realty' }).click();
    const tenant = new TenantPage(page, { id: '', name: 'Harbor Realty' });
    await expect(tenant.callTable).toHaveCount(3);
    const declined = tenant.rows('not in the allowed list');
    await expect(declined).toHaveCount(2);
    await expect(declined.filter({ hasText: '(FR)' })).toHaveCount(1);
    await expect(declined.filter({ hasText: 'not known' })).toHaveCount(1);
    const answered = tenant.callTable.filter({ hasText: '(GB)' }).filter({ hasNotText: 'not in the allowed list' });
    await expect(answered).toHaveCount(1);
    await expect(answered).toContainText('This app');
    // The buyer's webhooks were delivered twice. Each applies once, so the call is counted once.
    await expect(page.locator('.stat', { hasText: 'Calls' }).first()).toContainText('3');
  });

  test('a tenant created while the page is open appears without a reload', async ({ page, makeTenant }) => {
    await page.goto('/operator');
    await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();
    const tenant = await makeTenant({ tag: 'live list' });
    await expect(row(page, tenant.name)).toBeVisible({ timeout: 12_000 });
    await expect(row(page, tenant.name)).toContainText('0 of 1 live');
  });

  test('Platform setup shows all four steps done in the offline demo', async ({ page }) => {
    await page.goto('/operator');
    await page.getByRole('link', { name: 'Open Platform setup' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Platform setup' })).toBeVisible();
    for (const label of [/key/i, /public/i, /secret/i, /webhook/i]) await expect(page.getByText(label).first()).toBeVisible();
    await expect(page.getByText('Done')).toHaveCount(4);
  });

});

test.describe('a tenant that does not exist', () => {
  // The browser logs the 404 of the API request as a console error. That is the one error this page is allowed.
  test.use({ allowedConsole: [/status of 404/] });

  test('shows the error and a way back', async ({ page }) => {
    await page.goto('/operator/tenants/does-not-exist');
    await expect(page.getByText('Tenant not found.')).toBeVisible();
    await page.getByRole('link', { name: 'Back to tenants' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();
  });
});
