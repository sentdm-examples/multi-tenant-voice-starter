import type { APIRequestContext } from '@playwright/test';
import { expect, test, TenantPage } from '../support/fixtures';
import { mockState } from '../support/mock';
import { deleteTenant, uniqueName } from '../support/operator';

// The form that creates a tenant: what it refuses, what it creates at the mock of Sent, and what the tenant page then shows.

test.describe('create a tenant through the form', () => {
  test('an empty form is refused and the focus goes to the first field with a problem', async ({ page }) => {
    await page.goto('/operator/tenants/new');
    await expect(page.getByRole('heading', { level: 1, name: 'New tenant' })).toBeVisible();
    await page.getByRole('button', { name: 'Create tenant' }).click();
    await expect(page.getByText('Use 2 to 40 characters.')).toBeVisible();
    await expect(page.getByLabel('Business name')).toBeFocused();
    await expect(page.getByLabel('Business name')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText(/is created/)).toHaveCount(0);
  });

  test('each field names its own mistake before anything is sent', async ({ page }) => {
    let posted = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/api/operator/tenants')) posted += 1;
    });
    await page.goto('/operator/tenants/new');
    await page.getByLabel('Business name').fill('A');
    await page.getByRole('radio', { name: /^This app/ }).check();
    await page.getByRole('textbox', { name: /^Front desk number/ }).fill('212 555');
    await page.getByLabel('A number the tenant already holds, optional').fill('12345');
    await page.getByLabel('Area code for a new number, optional').fill('21');
    await page.getByLabel('Max concurrent calls').fill('0');
    await page.getByLabel('Allowed countries').fill('USA, C1');
    await page.getByLabel('Max call length in seconds').fill('59');
    await page.getByRole('button', { name: 'Create tenant' }).click();

    await expect(page.getByText('Use 2 to 40 characters.')).toBeVisible();
    await expect(page.getByText('Use E.164 format, such as +12125550100.')).toHaveCount(2);
    await expect(page.getByText('Give a number or an area code, not both.')).toBeVisible();
    await expect(page.getByText('Use a whole number from 1 to 50.')).toBeVisible();
    await expect(page.getByText('Use two letter country codes such as US, CA, or leave it empty for every country.')).toBeVisible();
    await expect(page.getByText('Use a whole number of seconds from 60 to 14400.')).toBeVisible();
    expect(posted).toBe(0);

    // An app tenant needs a desk number. An agent address has to be wss.
    await page.getByRole('textbox', { name: /^Front desk number/ }).fill('');
    await page.getByLabel('Business name').fill('Valid Name');
    await page.getByRole('button', { name: 'Create tenant' }).click();
    await expect(page.getByText('Calls answered by this app need a desk number to ring.')).toBeVisible();
    await page.getByRole('radio', { name: /^A voice agent/ }).check();
    await page.getByLabel('Agent address, optional').fill('https://agent.example.com');
    await page.getByRole('button', { name: 'Create tenant' }).click();
    await expect(page.getByText('Use a wss:// address without credentials.')).toBeVisible();
    expect(posted).toBe(0);
  });

  test('a valid form creates an app tenant: the number, the limits and the desk are on the tenant page @smoke', async ({ page, request }) => {
    const name = uniqueName('form app');
    await page.goto('/operator/tenants/new');
    await page.getByLabel('Business name').fill(`  ${name}  `);
    await page.getByRole('radio', { name: /^This app/ }).check();
    await page.getByRole('textbox', { name: /^Front desk number/ }).fill('+13125550199');
    await page.getByLabel('Max concurrent calls').fill('2');
    await page.getByLabel('Allowed countries').fill('us, ca');
    await page.getByLabel('Max call length in seconds').fill('1200');
    await page.getByLabel('Area code for a new number, optional').fill('312');
    await page.getByRole('button', { name: 'Create tenant' }).click();

    await expect(page.getByRole('heading', { name: `${name} is created` })).toBeVisible({ timeout: 30_000 });
    const number = ((await page.getByText(/^Number: /).textContent()) ?? '').match(/\+\d{7,15}/)?.[0];
    expect(number).toBeTruthy();
    await expect(page.getByText('decided by this app, with at most 2 at once')).toBeVisible();
    await expect(page.getByText('Ready')).toBeVisible();

    try {
      await page.getByRole('link', { name: 'Open the tenant' }).click();
      const id = page.url().split('/').pop() as string;
      const view = await new TenantPage(page, { id, name }).open();
      await expect(view.liveTile).toHaveText('0 of 2');
      await expect(page.locator('.stat', { hasText: 'Allowed countries' })).toContainText('US, CA');
      await expect(page.locator('.stat', { hasText: 'Max call length' })).toContainText('20 min 0 s');
      await expect(page.locator('.details')).toContainText('+13125550199');
      await expect(page.locator('.details')).toContainText(number as string);
      await expect(page.locator('.details')).toContainText('routes to callback');
      await expect(page.getByText('Sent asks this app what to do with each call.')).toBeVisible();
      expect((await mockState(request)).numbers.some((entry) => entry.number === number && entry.routesTo === 'callback')).toBe(true);
    } finally {
      await deleteByName(request, name);
    }
  });

  test('a voice agent tenant gets its own agent at Sent with the limits, and a wss address shows the signing secret once', async ({ page, request }) => {
    const name = uniqueName('form agent');
    await page.goto('/operator/tenants/new');
    await page.getByLabel('Business name').fill(name);
    await page.getByLabel('Greeting, optional').fill('Thanks for calling the test shop.');
    await page.getByLabel('Agent address, optional').fill('wss://agent.example.com/calls');
    await page.getByLabel('Max concurrent calls').fill('3');
    await page.getByRole('button', { name: 'Create tenant' }).click();

    try {
      await expect(page.getByRole('heading', { name: `${name} is created` })).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText('Shown once')).toBeVisible();
      const secret = (await page.locator('.copybox code').textContent()) ?? '';
      expect(secret.length).toBeGreaterThan(20);
      await expect(page.getByText('answered by the tenant\u2019s voice agent, with at most 3 at once')).toBeVisible();

      await page.getByRole('link', { name: 'Open the tenant' }).click();
      await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
      await expect(page.getByText('Sent holds these limits on the agent.')).toBeVisible();
      await expect(page.locator('.details')).toContainText('Thanks for calling the test shop.');
      await expect(page.locator('.details')).toContainText('wss://agent.example.com/calls');
      // The secret is not stored. A reload does not show it.
      await page.reload();
      await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
      await expect(page.getByText(secret)).toHaveCount(0);

      const held = (await mockState(request)).agents.find((agent) => agent.name === name);
      expect(held?.limits.max_concurrent_calls).toBe(3);
    } finally {
      await deleteByName(request, name);
    }
  });

  test('pressing Enter in a field submits the form once, and a double click creates one tenant', async ({ page, request }) => {
    const name = uniqueName('enter');
    await page.goto('/operator/tenants/new');
    await page.getByLabel('Business name').fill(name);
    await page.getByLabel('Business name').press('Enter');
    try {
      await expect(page.getByRole('heading', { name: `${name} is created` })).toBeVisible({ timeout: 30_000 });
    } finally {
      await deleteByName(request, name);
    }

    const twice = uniqueName('double');
    await page.goto('/operator/tenants/new');
    await page.getByLabel('Business name').fill(twice);
    await page.getByRole('button', { name: 'Create tenant' }).dblclick();
    try {
      await expect(page.getByRole('heading', { name: `${twice} is created` })).toBeVisible({ timeout: 30_000 });
      const list = (await (await request.get('/api/operator/tenants')).json()) as { tenants: { name: string }[] };
      expect(list.tenants.filter((tenant) => tenant.name === twice)).toHaveLength(1);
    } finally {
      await deleteByName(request, twice);
    }
  });

  test('Create another starts a clean form', async ({ page, request }) => {
    const name = uniqueName('another');
    await page.goto('/operator/tenants/new');
    await page.getByLabel('Business name').fill(name);
    await page.getByRole('button', { name: 'Create tenant' }).click();
    try {
      await expect(page.getByRole('heading', { name: `${name} is created` })).toBeVisible({ timeout: 30_000 });
      await page.getByRole('link', { name: 'Create another' }).click();
      await expect(page.getByLabel('Business name')).toHaveValue('');
    } finally {
      await deleteByName(request, name);
    }
  });
});

test.describe('a create that Sent or this app refuses with a conflict', () => {
  // The browser logs the 409 of the refused request as a console error. It is the one error these pages are allowed.
  test.use({ allowedConsole: [/status of 409/] });

  test('a second tenant with the same name, in other letters, is refused with the reason on the name field', async ({ page, makeTenant }) => {
    const first = await makeTenant({ tag: 'dupe' });
    await page.goto('/operator/tenants/new');
    await page.getByLabel('Business name').fill(`  ${first.name.toUpperCase()} `);
    await page.getByRole('radio', { name: /^This app/ }).check();
    await page.getByRole('textbox', { name: /^Front desk number/ }).fill('+12125550199');
    await page.getByRole('button', { name: 'Create tenant' }).click();
    await expect(page.getByText('A tenant with this name already exists.').first()).toBeVisible();
  });

  test('a number another tenant already uses is refused', async ({ page, makeTenant }) => {
    const first = await makeTenant({ tag: 'number owner' });
    await page.goto('/operator/tenants/new');
    await page.getByLabel('Business name').fill(uniqueName('number taken'));
    await page.getByRole('radio', { name: /^This app/ }).check();
    await page.getByRole('textbox', { name: /^Front desk number/ }).fill('+12125550199');
    await page.getByLabel('A number the tenant already holds, optional').fill(first.number as string);
    await page.getByLabel('Area code for a new number, optional').fill('');
    await page.getByRole('button', { name: 'Create tenant' }).click();
    await expect(page.getByText('Another tenant uses this number.')).toBeVisible();
  });
});

async function deleteByName(request: APIRequestContext, name: string): Promise<void> {
  const list = (await (await request.get('/api/operator/tenants')).json()) as { tenants: { id: string; name: string }[] };
  for (const tenant of list.tenants.filter((entry) => entry.name === name)) {
    await deleteTenant(request, tenant.id);
    expect((await request.get(`/api/operator/tenants/${tenant.id}`)).status()).toBe(404);
  }
}
