import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page } from '@playwright/test';
import { OPERATOR_PASSWORD } from './env';

// Records docs/demo.gif: Chromium driven by Playwright against the offline demo (the mock of Sent, no account, no key, nothing leaves this machine).
// Needs ffmpeg. Run it with `npm run demo:gif`, which builds the app first.

const APP_PORT = 3300;
const MOCK_PORT = 4310;
const APP = `http://127.0.0.1:${APP_PORT}`;
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const OUT = 'docs/demo.gif';
const pause = (page: Page, ms: number) => page.waitForTimeout(ms);

function startDemo(): Promise<ChildProcess> {
  const child = spawn('npx', ['tsx', 'scripts/demo.ts', '--production', `--app-port=${APP_PORT}`, `--mock-port=${MOCK_PORT}`], { env: { ...process.env, FORCE_COLOR: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The demo did not start in 120 seconds.')), 120_000);
    child.stdout?.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('The demo is running')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.on('exit', (code) => reject(new Error(`The demo exited with ${code}.`)));
  });
}

async function simulateCall(number: string, peer: string, durationMs: number): Promise<{ outcome: string }> {
  const response = await fetch(`${MOCK}/__mock/calls`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ number, peer, durationMs }) });
  if (!response.ok) throw new Error(`The mock answered ${response.status}.`);
  return (await response.json()) as { outcome: string };
}

async function main(): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), 'demo-gif-'));
  const demo = await startDemo();
  try {
    const browser = await chromium.launch({ channel: 'chromium', slowMo: 280 });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, recordVideo: { dir: work, size: { width: 1280, height: 800 } } });
    const page = await context.newPage();

    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style');
        style.textContent = '.present-note { display: none; }';
        document.head.append(style);
      });
    });
    await page.goto(`${APP}/operator`);
    await page.getByLabel('Password', { exact: true }).fill(OPERATOR_PASSWORD);
    await pause(page, 500);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { level: 1, name: 'Tenants' }).waitFor();
    // The presentation view (components/PresentView.tsx): no developer identifiers, a solid header, one quiet line below the page.
    await page.goto(`${APP}/operator?view=present`);
    await page.getByText('Maple Street Dental').first().waitFor();
    // The recording has no notice line; the README says what the demo runs on.
    await pause(page, 1800);

    // A new tenant answered by this app: an India desk that takes calls from India and the United States, two at a time.
    await page.getByRole('link', { name: 'New tenant' }).first().click();
    await page.getByRole('heading', { level: 1, name: 'New tenant' }).waitFor();
    await page.getByLabel('Business name').pressSequentially('Mumbai Travel Desk', { delay: 45 });
    await page.getByRole('radio', { name: /^This app/ }).check();
    await page.getByRole('textbox', { name: /^Front desk number/ }).fill('+13125550199');
    await page.getByLabel('Max concurrent calls').fill('2');
    await page.getByLabel('Allowed countries').fill('');
    await page.getByLabel('Allowed countries').pressSequentially('IN, US', { delay: 80 });
    await page.getByLabel('Area code for a new number, optional').fill('312');
    await pause(page, 900);
    await page.getByRole('button', { name: 'Create tenant' }).click();
    await page.getByRole('heading', { name: 'Mumbai Travel Desk is created' }).waitFor({ timeout: 30_000 });
    const number = ((await page.getByText(/^Number: /).textContent()) ?? '').match(/\+\d{7,15}/)?.[0];
    if (!number) throw new Error('The tenant page shows no number.');
    await pause(page, 1800);
    await page.getByRole('link', { name: 'Open the tenant' }).click();
    await page.getByRole('heading', { level: 1, name: 'Mumbai Travel Desk' }).waitFor();
    await pause(page, 1500);
    const limits = await page.getByRole('heading', { name: 'Limits' }).first().boundingBox();
    if (limits) await page.evaluate((y) => window.scrollBy(0, y), limits.y - 80);
    await pause(page, 2200);

    // A call from India is answered. A call from the United Kingdom, which is not in the list, is turned away with its reason.
    const first = await simulateCall(number, '+919999900123', 16_000);
    if (first.outcome !== 'connected') throw new Error(`The call from India was ${first.outcome}.`);
    await page.getByText('(IN), inbound').first().waitFor({ timeout: 15_000 });
    const table = await page.locator('table.table').boundingBox();
    if (table) await page.evaluate((y) => window.scrollBy(0, y), table.y - 150);
    await pause(page, 2800);
    const second = await simulateCall(number, '+442079460123', 3_000);
    if (second.outcome !== 'rejected') throw new Error(`The call from the United Kingdom was ${second.outcome}.`);
    await page.getByText("Turned away: the other party's country is not in the allowed list.").first().waitFor({ timeout: 15_000 });
    await pause(page, 3800);

    const video = page.video();
    await context.close();
    await browser.close();
    const webm = await video?.path();
    if (!webm) throw new Error('No video was recorded.');

    mkdirSync('docs', { recursive: true });
    const palette = join(work, 'palette.png');
    const filters = 'fps=8,scale=800:-1:flags=lanczos';
    const ffmpeg = (args: string[]) => {
      const result = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });
      if (result.status !== 0) throw new Error('ffmpeg failed. It has to be installed.');
    };
    ffmpeg(['-ss', '1', '-i', webm, '-vf', `${filters},palettegen=max_colors=48`, palette]);
    ffmpeg(['-ss', '1', '-i', webm, '-i', palette, '-lavfi', `${filters}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4`, '-loop', '0', OUT]);
    console.log(`Wrote ${OUT}`);
  } finally {
    demo.kill('SIGTERM');
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
