import { expect, test as setup } from '@playwright/test';
import { OPERATOR_PASSWORD, STORAGE_STATE } from '../env';

// Signs in once, through the form, and keeps the session cookie for every other project. The cookie lasts 12 hours.
setup('sign in as the operator', async ({ page }) => {
  await page.goto('/operator');
  await page.getByLabel('Password', { exact: true }).fill(OPERATOR_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();
  await page.context().storageState({ path: STORAGE_STATE });
});
