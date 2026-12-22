import type { Page } from '@playwright/test';
import { expect, test, TenantPage } from '../support/fixtures';
import { deleteTenant } from '../support/operator';

// Text a person or Sent controls: a tenant's name, its greeting and the numbers. Each shows as text wherever it appears, and no script in
// it runs. The page sets window.__xss when a payload runs.

const PAYLOADS = [
  { tag: 'img', name: '<img src=x onerror="window.__xss=1">' },
  { tag: 'svg', name: '"><svg onload=window.__xss=1>' },
  { tag: 'script', name: '<script>window.__xss=1</script>' },
  { tag: 'attr', name: "' onmouseover='window.__xss=1" },
  { tag: 'entity', name: '&lt;b&gt;bold&lt;/b&gt; $' + '{7*7} {{7*7}}' },
];

const ran = (page: Page) => page.evaluate(() => (window as unknown as { __xss?: number }).__xss);

test.describe('user controlled text is shown as text', () => {
  for (const payload of PAYLOADS) {
    test(`a tenant name like ${payload.tag} is escaped on the dashboard, the tenant page, its dialogs and the created page`, async ({ page, request }) => {
      const name = payload.name.slice(0, 40);
      const greeting = `Hello ${payload.name}`;
      await page.goto('/operator/tenants/new');
      await page.getByLabel('Business name').fill(name);
      await page.getByLabel('Greeting, optional').fill(greeting);
      await page.getByRole('button', { name: 'Create tenant' }).click();
      const created = page.getByRole('heading', { level: 2 }).filter({ hasText: 'is created' });
      await expect(created).toBeVisible({ timeout: 30_000 });
      await expect(created).toHaveText(`${name} is created`);
      const id = (await page.getByRole('link', { name: 'Open the tenant' }).getAttribute('href'))?.split('/').pop() as string;
      try {
        expect(await ran(page)).toBeUndefined();

        await page.goto('/operator');
        const row = page.getByRole('listitem').filter({ has: page.getByRole('strong').filter({ hasText: name }) });
        await expect(row.first()).toBeVisible();
        await expect(page.getByRole('link', { name: `Open ${name}` })).toBeVisible();
        expect(await ran(page)).toBeUndefined();

        await page.goto(`/operator/tenants/${id}`);
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
        await expect(page.locator('.details')).toContainText(greeting);
        expect(await ran(page)).toBeUndefined();
        const dialogs: [string, string][] = [['Suspend', `Suspend ${name}?`], ['Delete', `Delete ${name}?`]];
        for (const [button, title] of dialogs) {
          await page.getByRole('button', { name: button, exact: true }).click();
          await expect(page.getByRole('dialog').getByRole('heading')).toHaveText(title);
          await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
        }
        expect(await ran(page)).toBeUndefined();
        // Nothing of the payload became an element.
        expect(await page.locator('main img[src="x"], main svg[onload], main script:not([src])').count()).toBe(0);
        expect(await page.title()).not.toContain('<');
      } finally {
        await deleteTenant(request, id);
      }
    });
  }

  test('the name of a tenant is also safe in the API JSON and in the page title', async ({ page, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'xss', name: '<b>bold</b> shop' });
    const view = await new TenantPage(page, tenant).open();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('<b>bold</b> shop');
    expect(await page.locator('h1 b').count()).toBe(0);
    expect(view.tenant.name).toBe('<b>bold</b> shop');
  });

  test('text in the address is not reflected into the page', async ({ page }) => {
    await page.goto('/operator?expired=1&x=<img src=x onerror=window.__xss=1>');
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' }).or(page.getByRole('heading', { level: 1, name: 'Tenants' }))).toBeVisible();
    expect(await ran(page)).toBeUndefined();
    expect(await page.content()).not.toContain('onerror=window.__xss');
  });
});
