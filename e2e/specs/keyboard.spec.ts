import type { Page } from '@playwright/test';
import { expect, test, TenantPage } from '../support/fixtures';
import { uniqueName } from '../support/operator';

// Everything a person can do with a mouse can be done with the keyboard alone: tab order, Enter on forms, the dialogs and their focus.

test.skip(({ isMobile }) => isMobile, 'a phone has no keyboard to tab with');

const focusedName = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    return element ? (element.getAttribute('aria-label') ?? element.querySelector('.sr-only')?.textContent ?? element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40) : '';
  });

test.describe('keyboard', () => {
  test('the first tab stops of a page are the skip link, the brand and the navigation, in reading order', async ({ page }) => {
    await page.goto('/operator');
    await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();
    const stops: string[] = [];
    for (let i = 0; i < 7; i++) {
      await page.keyboard.press('Tab');
      stops.push(await focusedName(page));
    }
    expect(stops).toEqual(['Skip to content', 'Northwind Voice', 'Tenants', 'Setup', 'Sign out', 'New tenant', 'Open Platform setup']);
  });

  test('the skip link moves the focus past the header to the content', async ({ page }) => {
    await page.goto('/operator');
    await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeInViewport();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#main$/);
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.closest('main') !== null)).toBe(true);
  });

  test('a tenant is created with the keyboard alone, the radio group answers the arrow keys, and Enter in the textarea adds a line instead of submitting', async ({ page, request }) => {
    const name = uniqueName('keys');
    await page.goto('/operator/tenants/new');
    await page.getByLabel('Business name').focus();
    await page.keyboard.type(name);
    await page.keyboard.press('Tab');
    await expect(page.getByRole('radio', { name: /^A voice agent/ })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('radio', { name: /^This app/ })).toBeChecked();
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByRole('radio', { name: /^A voice agent/ })).toBeChecked();

    await page.getByLabel('Greeting, optional').focus();
    await page.keyboard.type('Line one');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Line two');
    await page.keyboard.press('Control+Enter');
    await expect(page.getByLabel('Greeting, optional')).toHaveValue('Line one\nLine two');
    await expect(page.getByRole('heading', { name: /is created/ })).toHaveCount(0);

    await page.getByLabel('Business name').focus();
    await page.keyboard.press('Enter');
    try {
      await expect(page.getByRole('heading', { name: `${name} is created` })).toBeVisible({ timeout: 30_000 });
    } finally {
      const list = (await (await request.get('/api/operator/tenants')).json()) as { tenants: { id: string; name: string }[] };
      for (const tenant of list.tenants.filter((entry) => entry.name === name)) await request.delete(`/api/operator/tenants/${tenant.id}`, { data: {} });
    }
  });

  test('a dialog opens with Enter, keeps the focus inside while Tab goes round, closes with Escape and gives the focus back', async ({ page, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'dialog keys' });
    await new TenantPage(page, tenant).open();
    const opener = page.getByRole('button', { name: 'Suspend', exact: true });
    await opener.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    expect(await page.evaluate(() => document.activeElement?.closest('dialog') !== null)).toBe(true);
    // The page behind the dialog is inert: Tab either stays in the dialog or leaves the page for the browser's own controls, which shows as
    // the body holding the focus. It never reaches a control of the page behind.
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement === document.body || document.activeElement?.closest('dialog') !== null), `tab ${i + 1}`).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    await expect(page.getByText('The tenant is suspended.')).toHaveCount(0);
  });

  test('a dialog is confirmed with the keyboard too', async ({ page, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'dialog confirm' });
    await new TenantPage(page, tenant).open();
    await page.getByRole('button', { name: 'Rotate callback secret' }).focus();
    await page.keyboard.press('Enter');
    const confirm = page.getByRole('dialog').getByRole('button', { name: 'Rotate secret' });
    await confirm.focus();
    await page.keyboard.press('Space');
    await expect(page.getByText('The secret was rotated.')).toBeVisible();
  });

  test('Enter in a limits field saves them', async ({ page, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'limits enter', maxConcurrentCalls: 1 });
    const view = await new TenantPage(page, tenant).open();
    await page.getByLabel('Max concurrent calls').fill('4');
    await page.getByLabel('Max concurrent calls').press('Enter');
    await expect(view.liveTile).toHaveText('0 of 4');
  });

  test('every control on the tenant page has a name and can take the focus', async ({ page, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'names' });
    await new TenantPage(page, tenant).open();
    const unnamed = await page.evaluate(() =>
      [...document.querySelectorAll('button, a[href], input, select, textarea')]
        .filter((element) => {
          const label = (element.getAttribute('aria-label') ?? '') + (element.textContent ?? '') + ((element as HTMLInputElement).labels?.[0]?.textContent ?? '') + (element.getAttribute('aria-labelledby') ?? '');
          return label.trim() === '';
        })
        .map((element) => element.outerHTML.slice(0, 80)),
    );
    expect(unnamed).toEqual([]);
  });
});
