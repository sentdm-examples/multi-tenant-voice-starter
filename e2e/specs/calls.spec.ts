import { expect, test, TenantPage } from '../support/fixtures';
import { mockState, placeCall } from '../support/mock';

// Calls placed through the mock, and what the tenant page shows for each: the concurrent call limit, the country list, the reasons.

test.describe('an app tenant: Sent asks this app about every call', () => {
  test('two overlapping calls: one connects, the second is turned away busy, and the slot is free again when the first ends @smoke', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'overlap', maxConcurrentCalls: 1 });
    const view = await new TenantPage(page, tenant).open();
    await expect(view.liveTile).toHaveText('0 of 1');
    await expect(page.getByText('No calls yet')).toBeVisible();

    const first = await call(tenant, { peer: '+14155550142', durationMs: 7000 });
    expect(first.outcome).toBe('connected');
    const second = await call(tenant, { peer: '+14155550143', durationMs: 1500 });
    expect(second).toMatchObject({ outcome: 'rejected', reason: 'busy' });

    const busy = view.rows('Turned away at the concurrent call limit');
    await expect(busy).toHaveCount(1, { timeout: 10_000 });
    await expect(busy).toContainText('+1415***0143 (US), inbound');
    await expect(busy).toContainText('Turned away');
    await expect(busy).toContainText(/decided in \d+ ms/);
    const running = view.rows('+1415***0142');
    await expect(running).toContainText('In progress');
    await expect(running).toContainText('Counts against the limit');
    await expect(view.liveTile).toHaveText('1 of 1');
    await expect(page.locator('.stat', { hasText: 'Turned away at a limit' })).toContainText('1');

    // The first call ends at the mock, which sends call.completed. The page learns it without a reload.
    await expect(running).toContainText('Completed', { timeout: 20_000 });
    await expect(running).not.toContainText('Counts against the limit');
    await expect(view.liveTile).toHaveText('0 of 1');
    expect((await call(tenant, { peer: '+14155550144', durationMs: 1000 })).outcome).toBe('connected');
  });

  test('a caller from another country and a hidden caller are declined, and neither uses a slot', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'countries', maxConcurrentCalls: 1, allowedCountries: ['US'] });
    const view = await new TenantPage(page, tenant).open();

    expect(await call(tenant, { peer: '+442079460123', durationMs: 5000 })).toMatchObject({ outcome: 'rejected', reason: 'declined', peerCountry: 'GB' });
    expect(await call(tenant, { peer: null, durationMs: 5000 })).toMatchObject({ outcome: 'rejected', reason: 'declined', peerCountry: null });
    // A number that has no country in the list is declined too.
    expect(await call(tenant, { peer: '+33142685300', durationMs: 5000 })).toMatchObject({ outcome: 'rejected', reason: 'declined', peerCountry: 'FR' });

    const declined = view.rows("the other party's country is not in the allowed list");
    await expect(declined).toHaveCount(3, { timeout: 10_000 });
    await expect(declined.filter({ hasText: '+4420****0123 (GB)' })).toHaveCount(1);
    await expect(declined.filter({ hasText: 'not known' })).toHaveCount(1);
    await expect(declined.filter({ hasText: '(FR)' })).toHaveCount(1);
    await expect(view.liveTile).toHaveText('0 of 1');
    // The country check comes before the count, so a declined call is never reported as busy and the one slot is still free.
    await expect(view.callTable.filter({ hasText: 'concurrent call limit' })).toHaveCount(0);
    expect((await call(tenant, { peer: '+12125550142', durationMs: 5000 })).outcome).toBe('connected');
    await expect(view.liveTile).toHaveText('1 of 1');
  });

  test('with no country list every caller is answered, a hidden one included', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'every country', maxConcurrentCalls: 3, allowedCountries: null });
    const view = await new TenantPage(page, tenant).open();
    await expect(page.locator('.stat', { hasText: 'Allowed countries' })).toContainText('Every country');
    expect((await call(tenant, { peer: '+442079460123', durationMs: 4000 })).outcome).toBe('connected');
    expect((await call(tenant, { peer: null, durationMs: 4000 })).outcome).toBe('connected');
    await expect(view.liveTile).toHaveText('2 of 3', { timeout: 10_000 });
    await expect(view.callTable).toHaveCount(2);
  });

  test('a call the tenant app places is decided on the country it dials, not on the app user', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'outbound', maxConcurrentCalls: 2, allowedCountries: ['US'] });
    const view = await new TenantPage(page, tenant).open();
    expect((await call(tenant, { direction: 'outbound', peer: '+12125550142', durationMs: 3000 })).outcome).toBe('connected');
    expect(await call(tenant, { direction: 'outbound', peer: '+442079460123', durationMs: 3000 })).toMatchObject({ outcome: 'rejected', reason: 'declined' });
    await expect(view.rows('country is not in the allowed list')).toContainText('outbound', { timeout: 10_000 });
  });

  test('the usage tiles and the dashboard row count the calls that were turned away', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'usage', maxConcurrentCalls: 1, allowedCountries: ['US'] });
    await call(tenant, { durationMs: 2500 });
    await call(tenant, { peer: '+12125550143' });
    await call(tenant, { peer: '+442079460123' });
    const view = await new TenantPage(page, tenant).open();
    await expect(page.locator('.stat', { hasText: 'Turned away at a limit' })).toContainText('2');
    await expect(view.callTable).toHaveCount(3);
    await expect(page.locator('.stat', { hasText: 'Completed' })).toContainText('1', { timeout: 15_000 });

    await page.goto('/operator');
    const listed = page.getByRole('listitem').filter({ hasText: tenant.name });
    await expect(listed).toContainText('3 calls');
    await expect(listed).toContainText('2 turned away');
  });
});

test.describe('an agent tenant: Sent holds the limits and turns calls away itself', () => {
  test('the second caller at a limit of one is turned away by Sent with agent_busy, and the page says so', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'agent busy', routing: 'agent', maxConcurrentCalls: 1, allowedCountries: ['US'] });
    expect(tenant.routesTo).toBe('agent');
    const view = await new TenantPage(page, tenant).open();
    await expect(page.getByText('Sent holds these limits on the agent.')).toBeVisible();

    expect((await call(tenant, { durationMs: 8000 })).outcome).toBe('agent');
    expect((await call(tenant, { peer: '+12125550143', durationMs: 2000 })).outcome).toBe('agent_busy');

    const refused = view.rows('Sent turned the call away at the limit');
    await expect(refused).toHaveCount(1, { timeout: 10_000 });
    await expect(refused).toContainText('Agent');
    await expect(refused).toContainText('Failed');
    // Sent decided this one. The callback was never asked, so no decision time is shown.
    await expect(refused).not.toContainText('decided in');
    await expect(page.locator('.stat', { hasText: 'Turned away at a limit' })).toContainText('1');
    await expect(view.liveTile).toHaveText('1 of 1');
    await expect(view.rows('Agent').first()).toBeVisible();
  });

  test('saving new limits writes them to the agent at Sent and the new limit applies to the next call', async ({ page, request, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'agent limits', routing: 'agent', maxConcurrentCalls: 1, allowedCountries: ['US'] });
    const view = await new TenantPage(page, tenant).open();

    await page.getByLabel('Max concurrent calls').fill('2');
    await page.getByLabel('Allowed countries').fill('us, ca');
    await page.getByLabel('Max call length in seconds').fill('1200');
    await page.getByRole('button', { name: 'Save limits' }).click();
    await expect(page.getByText('Saved here and written to the agent at Sent.')).toBeVisible();
    await expect(view.liveTile).toHaveText('0 of 2');
    await expect(page.locator('.stat', { hasText: 'Allowed countries' })).toContainText('US, CA');
    await expect(page.locator('.stat', { hasText: 'Max call length' })).toContainText('20 min 0 s');
    await expect(page.locator('.stat', { hasText: 'Limits at Sent' })).toContainText('In sync');

    const held = (await mockState(request)).agents.find((agent) => agent.id === tenant.agentId);
    expect(held?.limits).toEqual({ max_call_seconds: 1200, max_concurrent_calls: 2, allowed_countries: ['US', 'CA'] });

    expect((await call(tenant, { durationMs: 6000 })).outcome).toBe('agent');
    expect((await call(tenant, { peer: '+14165550142', durationMs: 6000 })).outcome).toBe('agent');
    expect((await call(tenant, { peer: '+12125550143', durationMs: 1000 })).outcome).toBe('agent_busy');
    await expect(view.liveTile).toHaveText('2 of 2', { timeout: 10_000 });
  });

  test('the mock does not enforce an agent country list, so a caller from another country reaches the agent there', async ({ makeTenant, call }) => {
    test.info().annotations.push({
      type: 'mock gap',
      description:
        'Sent documents allowed_countries as the countries the agent may call and does not say which party is matched on an inbound call, so the mock does not enforce it. The real behavior is unverified. For a tenant answered by this app the country check is this starter\'s own and is tested above.',
    });
    const tenant = await makeTenant({ tag: 'agent countries', routing: 'agent', maxConcurrentCalls: 3, allowedCountries: ['US'] });
    expect((await call(tenant, { peer: '+442079460123', durationMs: 1500 })).outcome).toBe('agent');
    expect((await call(tenant, { peer: null, durationMs: 1500 })).outcome).toBe('agent');
  });
});

test.describe('simultaneous questions', () => {
  test('two simultaneous calls at a limit of one admit exactly one, sent from two browser contexts while the page shows the result @smoke', async ({ page, browser, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'race two', maxConcurrentCalls: 1 });
    const view = await new TenantPage(page, tenant).open();
    const first = await browser.newContext();
    const second = await browser.newContext();
    try {
      const [a, b] = await Promise.all([placeCall(first.request, tenant.number!, { peer: '+12125550142', durationMs: 6000 }), placeCall(second.request, tenant.number!, { peer: '+12125550143', durationMs: 6000 })]);
      expect([a.outcome, b.outcome].sort()).toEqual(['connected', 'rejected']);
      await expect(view.liveTile).toHaveText('1 of 1', { timeout: 10_000 });
      await expect(view.callTable).toHaveCount(2);
      await expect(view.rows('Turned away at the concurrent call limit')).toHaveCount(1);
      await expect(view.rows('Counts against the limit')).toHaveCount(1);
    } finally {
      await first.close();
      await second.close();
    }
  });

  test('ten simultaneous calls at a limit of three admit exactly three and turn seven away', async ({ page, request, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'race ten', maxConcurrentCalls: 3 });
    const view = await new TenantPage(page, tenant).open();
    const placed = await Promise.all(Array.from({ length: 10 }, (_, i) => placeCall(request, tenant.number!, { peer: `+1212555014${i}`, durationMs: 6000 })));
    expect(placed.filter((p) => p.outcome === 'connected')).toHaveLength(3);
    expect(placed.filter((p) => p.outcome === 'rejected' && p.reason === 'busy')).toHaveLength(7);
    await expect(view.callTable).toHaveCount(10, { timeout: 15_000 });
    await expect(view.liveTile).toHaveText('3 of 3');
    await expect(view.rows('Turned away at the concurrent call limit')).toHaveCount(7);
  });

  test('the same limit holds for an agent tenant: Sent admits the limit and turns the rest away with agent_busy', async ({ request, makeTenant }) => {
    const tenant = await makeTenant({ tag: 'race agent', routing: 'agent', maxConcurrentCalls: 2 });
    const placed = await Promise.all(Array.from({ length: 6 }, (_, i) => placeCall(request, tenant.number!, { peer: `+1212555015${i}`, durationMs: 4000 })));
    expect(placed.filter((p) => p.outcome === 'agent')).toHaveLength(2);
    expect(placed.filter((p) => p.outcome === 'agent_busy')).toHaveLength(4);
  });
});
