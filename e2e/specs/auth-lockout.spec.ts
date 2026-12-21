import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { OPERATOR_PASSWORD } from '../env';

// Sign in, sign out, a wrong password and the lockout. They run in order against a demo of their own: five failed attempts lock every
// sign in of that app for five minutes, so they must not share an app with the other specs.

test.describe.configure({ mode: 'serial', retries: 0 });
// The browser logs each refused sign in as a console error: a 401 for a wrong password and a 429 once locked out.
test.use({ allowedConsole: [/status of (401|429)/] });

const password = (page: Page) => page.getByLabel('Password', { exact: true });

test('the sign in form is labelled, has a show button, and its tab order is the password, Show, Sign in', async ({ page }) => {
  await page.goto('/operator');
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  await expect(password(page)).toHaveAttribute('type', 'password');
  await expect(password(page)).toHaveAttribute('autocomplete', 'current-password');
  await password(page).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Show password' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(password(page)).toHaveAttribute('type', 'text');
  await expect(page.getByRole('button', { name: 'Show password' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Enter');
  await expect(password(page)).toHaveAttribute('type', 'password');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeFocused();
});

test('an empty password is refused before a request is made, with the focus on the field', async ({ page }) => {
  let posted = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/api/operator/login')) posted += 1;
  });
  await page.goto('/operator');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Enter the operator password.')).toBeVisible();
  await expect(password(page)).toBeFocused();
  expect(posted).toBe(0);
});

test('a wrong password is refused with a message and sets no cookie', async ({ page, context }) => {
  await page.goto('/operator');
  await password(page).fill('not the password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The password is not correct.' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  expect((await context.cookies()).filter((cookie) => cookie.name === 'operator_session')).toHaveLength(0);
});

test('Enter signs in, the cookie is HttpOnly, lasts 12 hours and is not Secure over plain http, and Sign out ends the session', async ({ page, context, request }) => {
  await page.goto('/operator');
  await password(page).fill(OPERATOR_PASSWORD);
  await password(page).press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();

  const [cookie] = (await context.cookies()).filter((entry) => entry.name === 'operator_session');
  expect(cookie?.httpOnly).toBe(true);
  expect(cookie?.sameSite).toBe('Lax');
  expect(cookie?.secure).toBe(false);
  const hours = ((cookie?.expires ?? 0) - Date.now() / 1000) / 3600;
  expect(hours).toBeGreaterThan(11.9);
  expect(hours).toBeLessThanOrEqual(12.01);
  // The page cannot read it.
  expect(await page.evaluate(() => document.cookie)).not.toContain('operator_session');

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  expect((await context.cookies()).filter((entry) => entry.name === 'operator_session' && entry.value !== '')).toHaveLength(0);
  expect((await request.get('/api/operator/tenants')).status()).toBe(401);
  await page.goto('/operator/setup');
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  // The old cookie value, kept by someone who copied it, still verifies: a session is a signed expiry, not a record the server can end.
  // That is documented in docs/limitations.md. Here the browser has dropped it, which is what Sign out promises.
});

test('five wrong passwords lock the sign in, the sixth attempt is refused even with the right password, and the message says when to try again', async ({ page, request }) => {
  for (let attempt = 1; attempt <= 5; attempt++) {
    const response = await request.post('/api/operator/login', { data: { password: `wrong ${attempt}` } });
    expect(response.status(), `attempt ${attempt}`).toBe(401);
  }
  const locked = await request.post('/api/operator/login', { data: { password: OPERATOR_PASSWORD } });
  expect(locked.status()).toBe(429);
  expect(locked.headers()['retry-after']).toBe('300');
  expect(await locked.json()).toMatchObject({ code: 'too_many_attempts', error: 'Too many failed sign-in attempts. Wait a few minutes and try again.' });

  await page.goto('/operator');
  await password(page).fill(OPERATOR_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Too many failed sign-in attempts. Wait a few minutes and try again.' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
});
