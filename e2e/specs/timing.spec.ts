import type { Locator } from '@playwright/test';
import { expect, test, TenantPage } from '../support/fixtures';
import { setCallListFault } from '../support/mock';
import type { CallView } from '../../lib/client/types';

// Sent waits 2.5 seconds for the callback's answer. This app gives the read of Sent's calls 800 ms and the whole decision 1.5 seconds.
// Each call this app decides records how long that took, and the tenant page shows it, so the number can be read later against Sent.

const READ_BUDGET_MS = 800;
const DECISION_BUDGET_MS = 1500;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function decidedIn(row: Locator): Promise<number> {
  const text = (await row.getByText(/decided in \d+ ms/).textContent()) ?? '';
  return Number(/decided in (\d+) ms/.exec(text)?.[1]);
}

test.describe('the time of a call decision', () => {
  test('every call the app decides shows how long it took, and a call below the limit is decided far inside the budget @smoke', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'timing', maxConcurrentCalls: 3, allowedCountries: ['US'] });
    await call(tenant, { peer: '+12125550142', durationMs: 5000 });
    await call(tenant, { peer: '+442079460123', durationMs: 5000 });
    const view = await new TenantPage(page, tenant).open();
    await expect(view.callTable).toHaveCount(2);
    for (const row of await view.callTable.all()) {
      await expect(row).toContainText(/decided in \d+ ms/);
      expect(await decidedIn(row)).toBeLessThan(DECISION_BUDGET_MS);
    }
  });

  test('the number is in the API too, as milliseconds, and a call Sent decided has none', async ({ request, makeTenant, call }) => {
    const app = await makeTenant({ tag: 'timing api', maxConcurrentCalls: 1 });
    await call(app, { peer: '+12125550142', durationMs: 3000 });
    const agent = await makeTenant({ tag: 'timing agent', routing: 'agent', maxConcurrentCalls: 1 });
    await call(agent, { peer: '+12125550142', durationMs: 3000 });

    const decided = ((await (await request.get(`/api/operator/tenants/${app.id}/calls`)).json()) as { calls: CallView[] }).calls;
    expect(decided).toHaveLength(1);
    expect(Number.isInteger(decided[0]?.decisionMs)).toBe(true);
    expect(decided[0]?.decisionMs).toBeLessThan(DECISION_BUDGET_MS);
    const byAgent = ((await (await request.get(`/api/operator/tenants/${agent.id}/calls`)).json()) as { calls: CallView[] }).calls;
    expect(byAgent.length).toBeGreaterThanOrEqual(1);
    expect(byAgent.every((entry) => entry.decisionMs === null)).toBe(true);
  });

  test('at the limit with a slow list inside the read budget, the decision includes the read and stays under the 1.5 second budget', async ({ page, request, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'timing slow', maxConcurrentCalls: 1 });
    await call(tenant, { peer: '+12125550142', loseEnd: true, durationMs: 800 });
    await wait(1400);
    await setCallListFault(request, tenant.number!, { delayMs: 400 });

    // The read finds the first call ended, so the second call is admitted, and the time it took is on the page.
    expect((await call(tenant, { peer: '+12125550143', durationMs: 3000 })).outcome).toBe('connected');
    const view = await new TenantPage(page, tenant).open();
    const row = view.rows('+1212***0143');
    await expect(row).toContainText('decided in');
    const ms = await decidedIn(row);
    expect(ms).toBeGreaterThanOrEqual(400);
    expect(ms).toBeLessThan(READ_BUDGET_MS + 400);
    expect(ms).toBeLessThan(DECISION_BUDGET_MS);
    // A call decided without a read of the list is much faster than one that waited for it.
    expect(await decidedIn(view.rows('+1212***0142'))).toBeLessThan(ms);
  });

  test('a read slower than its budget is abandoned at about 800 ms and the call is decided with the count the app holds', async ({ page, request, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'timing late', maxConcurrentCalls: 1 });
    await call(tenant, { peer: '+12125550142', loseEnd: true, durationMs: 800 });
    await wait(1400);
    await setCallListFault(request, tenant.number!, { delayMs: 5000 });

    expect(await call(tenant, { peer: '+12125550143', durationMs: 2000 })).toMatchObject({ outcome: 'rejected', reason: 'busy' });
    const view = await new TenantPage(page, tenant).open();
    const row = view.rows('Turned away at the concurrent call limit');
    const ms = await decidedIn(row);
    expect(ms).toBeGreaterThanOrEqual(READ_BUDGET_MS - 100);
    expect(ms).toBeLessThan(DECISION_BUDGET_MS);
    // The mock held the read for 5 seconds. The app did not wait for it.
    expect(ms).toBeLessThan(5000);
  });
});
