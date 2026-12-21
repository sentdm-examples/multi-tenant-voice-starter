import type { Locator, Page } from '@playwright/test';
import { expect, test, TenantPage } from '../support/fixtures';
import { mockState, setCallListFault } from '../support/mock';

// What the app does when a webhook is lost or Sent's list of calls misbehaves. The mock is the stand in for Sent: a call can connect with
// no answered signal, end with no end webhook, be left out of the list, and the list can fail or answer late. Each case is driven from the
// mock and read on the tenant page, which is what an operator would look at.

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The decision time the page shows for the row, in milliseconds.
async function decidedIn(row: Locator): Promise<number> {
  const text = (await row.getByText(/decided in \d+ ms/).textContent()) ?? '';
  return Number(/decided in (\d+) ms/.exec(text)?.[1]);
}

const reconcile = async (page: Page) => {
  await page.getByRole('button', { name: 'Reconcile calls' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Read the recent calls of this number from Sent.' })).toBeVisible();
};

test.describe('a connected call with no answered signal', () => {
  test('keeps its slot however old it is, and a second call is turned away busy while the page marks the live call as counting', async ({ page, request, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'no answer', maxConcurrentCalls: 1 });
    const view = await new TenantPage(page, tenant).open();

    // The call started 170 seconds ago, like the one seen on 2026-12-20, and Sent's record of it still reads INITIATED.
    const held = await call(tenant, { noAnswerSignal: true, durationMs: 120_000, backdateSeconds: 170 });
    expect(held.outcome).toBe('connected');
    const running = view.rows('Counts against the limit');
    await expect(running).toHaveCount(1, { timeout: 10_000 });
    await expect(running).toContainText('Ringing');
    await expect(view.liveTile).toHaveText('1 of 1');

    // At the limit the app reads Sent's list. The list holds the call, not ended, so it stays counted.
    const second = await call(tenant, { peer: '+12125550143', durationMs: 1500 });
    expect(second).toMatchObject({ outcome: 'rejected', reason: 'busy' });
    expect((await mockState(request)).listReads[tenant.number!]).toBeGreaterThanOrEqual(1);
    await expect(view.rows('Turned away at the concurrent call limit')).toHaveCount(1, { timeout: 10_000 });
    await expect(running).toContainText('Counts against the limit');
    await expect(view.liveTile).toHaveText('1 of 1');
    // Reconcile reads the same list and changes nothing for a call Sent still holds as live.
    await reconcile(page);
    await expect(running).toContainText('Ringing');
    await expect(view.liveTile).toHaveText('1 of 1');
  });

  test('a call held for 65 seconds, past the 60 second lag of Sent\'s list, still holds its slot and ends cleanly', async ({ page, makeTenant, call, browserName, isMobile }) => {
    test.skip(browserName !== 'chromium' || isMobile, 'a real time wait, run once');
    test.setTimeout(150_000);
    const tenant = await makeTenant({ tag: 'long call', maxConcurrentCalls: 1 });
    const view = await new TenantPage(page, tenant).open();
    const started = Date.now();
    expect((await call(tenant, { noAnswerSignal: true, durationMs: 75_000 })).outcome).toBe('connected');

    // Below the lag, then past it: the call is listed by Sent as live the whole time, so no read closes it and no second call gets in.
    for (const atSeconds of [20, 66]) {
      await wait(Math.max(0, started + atSeconds * 1000 - Date.now()));
      expect(await call(tenant, { peer: '+12125550143', durationMs: 500 })).toMatchObject({ outcome: 'rejected', reason: 'busy' });
      await expect(view.liveTile).toHaveText('1 of 1');
    }
    await expect(view.rows('Counts against the limit')).toHaveCount(1);

    // At 75 seconds the call ends at the mock, which sends call.completed. The slot is free again.
    await expect(view.rows('Completed')).toHaveCount(1, { timeout: 30_000 });
    await expect(view.liveTile).toHaveText('0 of 1');
    expect((await call(tenant, { peer: '+12125550144', durationMs: 500 })).outcome).toBe('connected');
  });
});

test.describe('Sent lists a call as ended and its end webhook never came', () => {
  test('the next question at the limit settles it and is admitted, then the page shows the first call ended', async ({ page, request, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'lost end', maxConcurrentCalls: 1 });
    const view = await new TenantPage(page, tenant).open();

    expect((await call(tenant, { peer: '+12125550142', loseEnd: true, durationMs: 1200 })).outcome).toBe('connected');
    await wait(1800);
    // The call is over at Sent, and this app was never told, so it still counts.
    await expect(view.rows('+1212***0142')).toContainText('In progress', { timeout: 10_000 });
    await expect(view.liveTile).toHaveText('1 of 1');
    expect((await mockState(request)).listReads[tenant.number!] ?? 0).toBe(0);

    const next = await call(tenant, { peer: '+12125550143', durationMs: 6000 });
    expect(next.outcome).toBe('connected');
    expect((await mockState(request)).listReads[tenant.number!]).toBe(1);

    await expect(view.rows('+1212***0142')).toContainText('Completed', { timeout: 10_000 });
    await expect(view.rows('+1212***0143')).toContainText('In progress');
    await expect(view.liveTile).toHaveText('1 of 1');
    await expect(view.callTable.filter({ hasText: 'concurrent call limit' })).toHaveCount(0);
  });

  test('Reconcile calls settles it without a question', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'reconcile', maxConcurrentCalls: 3 });
    const view = await new TenantPage(page, tenant).open();
    await call(tenant, { peer: '+12125550142', loseEnd: true, durationMs: 1000 });
    await call(tenant, { peer: '+12125550143', durationMs: 60_000 });
    await wait(1600);
    await expect(view.liveTile).toHaveText('2 of 3', { timeout: 10_000 });

    await reconcile(page);
    await expect(view.rows('+1212***0142')).toContainText('Completed');
    await expect(view.rows('+1212***0142')).not.toContainText('Counts against the limit');
    // The other call is still live at Sent.
    await expect(view.rows('+1212***0143')).toContainText('In progress');
    await expect(view.liveTile).toHaveText('1 of 3');
    await expect(page.locator('.stat', { hasText: 'Completed' })).toContainText('1');
  });
});

test.describe('Reconcile calls when Sent cannot be read', () => {
  // The browser logs the 502 of the failed request as a console error. It is the one error this page is allowed.
  test.use({ allowedConsole: [/status of 502/] });

  test('says so and changes nothing', async ({ page, request, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'reconcile fails', maxConcurrentCalls: 1 });
    const view = await new TenantPage(page, tenant).open();
    await call(tenant, { peer: '+12125550142', loseEnd: true, durationMs: 800 });
    await wait(1400);
    await setCallListFault(request, tenant.number!, { fail: true });
    await page.getByRole('button', { name: 'Reconcile calls' }).click();
    await expect(page.getByRole('region', { name: 'Actions' }).getByRole('alert')).toContainText('Sent returned an error: The mock was told to fail this read.');
    await expect(view.rows('+1212***0142')).toContainText('In progress');
  });
});

test.describe('Sent\'s list of calls fails or is late at the limit', () => {
  test('a failing read turns the second call away, the first still counts, and a later read recovers', async ({ page, request, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'read fails', maxConcurrentCalls: 1 });
    const view = await new TenantPage(page, tenant).open();

    // The first call ended at Sent, so a working read would free its slot. With the read failing, the app cannot know.
    await call(tenant, { peer: '+12125550142', loseEnd: true, durationMs: 800 });
    await wait(1400);
    await setCallListFault(request, tenant.number!, { fail: true });

    const second = await call(tenant, { peer: '+12125550143', durationMs: 5000 });
    expect(second).toMatchObject({ outcome: 'rejected', reason: 'busy' });
    const failedReads = (await mockState(request)).listReads[tenant.number!] ?? 0;
    expect(failedReads).toBeGreaterThanOrEqual(1);
    await expect(view.rows('Turned away at the concurrent call limit')).toHaveCount(1, { timeout: 10_000 });
    await expect(view.rows('+1212***0142')).toContainText('In progress');
    await expect(view.liveTile).toHaveText('1 of 1');
    // The failed read costs no more than its budget.
    expect(await decidedIn(view.rows('Turned away at the concurrent call limit'))).toBeLessThan(1500);

    // Sent recovers. The failed read is reused for 3 seconds, then the next question asks again and finds the first call ended.
    await setCallListFault(request, tenant.number!, {});
    await wait(3300);
    expect((await call(tenant, { peer: '+12125550144', durationMs: 5000 })).outcome).toBe('connected');
    await expect(view.rows('+1212***0142')).toContainText('Completed', { timeout: 10_000 });
    expect((await mockState(request)).listReads[tenant.number!]).toBeGreaterThan(failedReads);
  });

  test('a read slower than its budget is abandoned: the second call is turned away inside the time Sent waits, and the first still counts', async ({ page, request, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'read late', maxConcurrentCalls: 1 });
    const view = await new TenantPage(page, tenant).open();
    await call(tenant, { peer: '+12125550142', loseEnd: true, durationMs: 800 });
    await wait(1400);
    await setCallListFault(request, tenant.number!, { delayMs: 3000 });

    const started = Date.now();
    const second = await call(tenant, { peer: '+12125550143', durationMs: 5000 });
    const took = Date.now() - started;
    expect(second).toMatchObject({ outcome: 'rejected', reason: 'busy' });
    // Sent waits 2.5 seconds for the answer. The read is given up at 800 ms, and the whole call question stays inside 1.5 seconds.
    expect(took).toBeLessThan(2500);

    const turnedAway = view.rows('Turned away at the concurrent call limit');
    await expect(turnedAway).toHaveCount(1, { timeout: 10_000 });
    const ms = await decidedIn(turnedAway);
    expect(ms).toBeGreaterThanOrEqual(700);
    expect(ms).toBeLessThan(1500);
    await expect(view.rows('+1212***0142')).toContainText('In progress');
    await expect(view.liveTile).toHaveText('1 of 1');
  });
});

test.describe('Sent no longer lists a call', () => {
  test('Reconcile closes it as lost_track only once it is older than the lag', async ({ page, makeTenant, call }) => {
    const tenant = await makeTenant({ tag: 'unlisted', maxConcurrentCalls: 3 });
    const view = await new TenantPage(page, tenant).open();
    // Two calls that Sent does not list. One started 3 minutes ago, the other just now and may simply not be listed yet.
    await call(tenant, { peer: '+12125550142', unlisted: true, stuck: true, backdateSeconds: 180 });
    await call(tenant, { peer: '+12125550143', unlisted: true, stuck: true });
    await expect(view.liveTile).toHaveText('2 of 3', { timeout: 10_000 });

    await reconcile(page);
    const lost = view.rows('+1212***0142');
    await expect(lost).toContainText('Failed');
    await expect(lost).toContainText('This app lost track of the call');
    await expect(lost).not.toContainText('Counts against the limit');
    const young = view.rows('+1212***0143');
    await expect(young).toContainText('Ringing');
    await expect(young).toContainText('Counts against the limit');
    await expect(view.liveTile).toHaveText('1 of 3');
  });

  test('a question at the limit closes the old unlisted call and is admitted, and a young unlisted call is not closed', async ({ page, makeTenant, call }) => {
    const old = await makeTenant({ tag: 'unlisted old', maxConcurrentCalls: 1 });
    await call(old, { peer: '+12125550142', unlisted: true, stuck: true, backdateSeconds: 180 });
    expect((await call(old, { peer: '+12125550143', durationMs: 4000 })).outcome).toBe('connected');
    const oldView = await new TenantPage(page, old).open();
    await expect(oldView.rows('+1212***0142')).toContainText('This app lost track of the call');
    await expect(oldView.liveTile).toHaveText('1 of 1');

    const young = await makeTenant({ tag: 'unlisted young', maxConcurrentCalls: 1 });
    await call(young, { peer: '+12125550142', unlisted: true, stuck: true });
    expect(await call(young, { peer: '+12125550143', durationMs: 1500 })).toMatchObject({ outcome: 'rejected', reason: 'busy' });
    const youngView = await new TenantPage(page, young).open();
    await expect(youngView.rows('+1212***0142')).toContainText('Counts against the limit');
    await expect(youngView.liveTile).toHaveText('1 of 1');
  });
});
