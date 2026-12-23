import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, test, TenantPage } from '../support/fixtures';

// The presentation view (`?view=present`, components/PresentView.tsx) is what the README screenshots and the demo recording show. It must read
// like the product: no word of a test setup on the first screen, no developer identifiers, one quiet line further down, and the same
// accessibility as the default view. The default view is checked too, so that it keeps showing everything.

const NOTICE = 'Runs on a local stand in for Sent. Set SENT_DM_API_KEY to use your account.';
const TEST_WORDS = /\b(mock|mocked|simulated|simulation|demo|offline|stand in|fixture|harness)\b/i;

// The text that sits inside the first screen: every text node whose box starts above the bottom edge of the window.
async function firstScreenText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const out: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim();
      if (!text || !node.parentElement || getComputedStyle(node.parentElement).display === 'none') continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      if (box.height > 0 && box.top < window.innerHeight) out.push(text);
    }
    return out.join(' ');
  });
}

async function noSeriousViolations(page: Page, label: string): Promise<void> {
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const blocking = result.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical');
  expect(blocking.map((violation) => ({ rule: violation.id, nodes: violation.nodes.map((node) => node.target.join(' ')).slice(0, 5) })), `${label} has serious or critical violations`).toEqual([]);
}

test.describe('presentation view', () => {
  test('the first screen of every main page has no word of a test setup', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'present', maxConcurrentCalls: 1 });
    await call(tenant, { durationMs: 8000 });
    await call(tenant, { peer: '+442079460123' });
    await page.goto('/operator?view=present');
    await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();
    await expect(page.locator('.present-note')).toHaveText(NOTICE);
    expect(await firstScreenText(page)).not.toMatch(TEST_WORDS);
    for (const path of ['/operator/setup', '/operator/tenants/new', `/operator/tenants/${tenant.id}`]) {
      await page.goto(path);
      await expect(page.locator('.present-note')).toHaveText(NOTICE);
      expect(await firstScreenText(page), path).not.toMatch(TEST_WORDS);
    }
  });

  test('the notice is one quiet line below the first screen of a tenant page', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'present note' });
    await call(tenant, { durationMs: 2000 });
    await page.goto(`/operator/tenants/${tenant.id}?view=present`);
    const note = page.locator('.present-note');
    await expect(note).toHaveText(NOTICE);
    const box = await note.boundingBox();
    expect(box?.y ?? 0).toBeGreaterThan(page.viewportSize()?.height ?? 0);
  });

  test('the profile, agent and callback address are left out of the details, and the number and the desk stay', async ({ page, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'present details' });
    await page.goto(`/operator/tenants/${tenant.id}?view=present`);
    const details = page.locator('section[aria-labelledby="details-title"]');
    await expect(details.getByText('Number', { exact: true })).toBeVisible();
    await expect(details.getByText('Front desk', { exact: true })).toBeVisible();
    await expect(details.getByText('Sender profile', { exact: true })).toBeHidden();
    await expect(details.getByText('Voice agent', { exact: true })).toBeHidden();
    await expect(details.getByText(/prof_/)).toBeHidden();
    await expect(details.getByText('Callback address')).toBeHidden();
  });

  test('the choice is kept when the operator clicks through the console', async ({ page, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'present click' });
    await page.goto('/operator?view=present');
    await page.getByRole('link', { name: `Open ${tenant.name}` }).click();
    await expect(page.getByRole('heading', { level: 1, name: tenant.name })).toBeVisible();
    await expect(page.locator('.present-note')).toHaveText(NOTICE);
  });

  test('the default view still shows the identifiers and has no notice', async ({ page, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'present default' });
    await page.goto(`/operator/tenants/${tenant.id}`);
    await new TenantPage(page, tenant).open();
    await expect(page.locator('.present-note')).toHaveCount(0);
    const details = page.locator('section[aria-labelledby="details-title"]');
    await expect(details.getByText('Sender profile', { exact: true })).toBeVisible();
    await expect(details.getByText('Callback address')).toBeVisible();
  });

  test('the dashboard and a tenant page pass the accessibility scan in the presentation view', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'present axe', maxConcurrentCalls: 1 });
    await call(tenant, { durationMs: 8000 });
    await call(tenant, { peer: '+442079460123' });
    await page.goto('/operator?view=present');
    await expect(page.locator('.present-note')).toBeVisible();
    await noSeriousViolations(page, 'dashboard in the presentation view');
    await page.goto(`/operator/tenants/${tenant.id}`);
    await expect(page.locator('.present-note')).toBeVisible();
    await noSeriousViolations(page, 'tenant page in the presentation view');
  });
});
