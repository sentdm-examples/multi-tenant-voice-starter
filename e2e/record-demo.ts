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

    await page.goto(`${APP}/operator`);
    await page.getByLabel('Password', { exact: true }).fill(OPERATOR_PASSWORD);
    await pause(page, 600);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { level: 1, name: 'Tenants' }).waitFor();
    await pause(page, 1600);

    // Create a tenant that answers through this app, with a limit of one call at a time and United States callers only.
    await page.goto(`${APP}/operator/tenants/new`);
    await page.getByLabel('Business name').fill('Cedar Hill Vet');
    await page.getByRole('radio', { name: /^This app/ }).check();
    await page.getByRole('textbox', { name: /^Front desk number/ }).fill('+13125550199');
    await page.getByLabel('Max concurrent calls').fill('1');
    await page.getByLabel('Allowed countries').fill('US');
    await page.getByLabel('Area code for a new number, optional').fill('312');
    await pause(page, 800);
    await page.getByRole('button', { name: 'Create tenant' }).click();
    await page.getByRole('heading', { name: 'Cedar Hill Vet is created' }).waitFor({ timeout: 30_000 });
    const number = ((await page.getByText(/^Number: /).textContent()) ?? '').match(/\+\d{7,15}/)?.[0];
    if (!number) throw new Error('The tenant page shows no number.');
    await pause(page, 1200);
    await page.getByRole('link', { name: 'Open the tenant' }).click();
    await page.getByRole('heading', { level: 1, name: 'Cedar Hill Vet' }).waitFor();
    await pause(page, 1500);

    // A first call is admitted and stays up, and a second call at the limit is turned away with its reason.
    const first = await simulateCall(number, '+14155550142', 14_000);
    if (first.outcome !== 'connected') throw new Error(`The first call was ${first.outcome}.`);
    await page.getByText('1 of 1').first().waitFor({ timeout: 15_000 });
    await pause(page, 2200);
    const second = await simulateCall(number, '+14155550143', 3_000);
    if (second.outcome !== 'rejected') throw new Error(`The second call was ${second.outcome}.`);
    await page.getByText('Turned away at the concurrent call limit.').first().waitFor({ timeout: 15_000 });
    // Scroll so that the table of calls fills the window and the technical details below it stay out of the frame.
    const box = await page.locator('table.table').boundingBox();
    if (box) await page.evaluate((offset) => window.scrollBy(0, offset), box.y + box.height - 735);
    await pause(page, 3200);

    const confirm = (label: string) => page.getByRole('dialog').getByRole('button', { name: label, exact: true }).click();
    await page.getByRole('button', { name: 'Suspend', exact: true }).click();
    await pause(page, 1000);
    await confirm('Suspend');
    await page.getByText('The tenant is suspended.').waitFor();
    await pause(page, 2000);
    await page.getByRole('button', { name: 'Resume' }).click();
    await page.getByText('The tenant takes calls again.').waitFor();
    await pause(page, 1800);

    await page.getByRole('button', { name: 'Rotate callback secret' }).click();
    await pause(page, 1000);
    await confirm('Rotate secret');
    await page.getByText('The secret was rotated.').waitFor();
    await pause(page, 1200);
    await page.getByRole('button', { name: 'Test the callback' }).click();
    await page.getByText('Callback test: ok.').waitFor();
    await pause(page, 2500);

    const video = page.video();
    await context.close();
    await browser.close();
    const webm = await video?.path();
    if (!webm) throw new Error('No video was recorded.');

    mkdirSync('docs', { recursive: true });
    const palette = join(work, 'palette.png');
    const filters = 'fps=10,scale=800:-1:flags=lanczos';
    const ffmpeg = (args: string[]) => {
      const result = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });
      if (result.status !== 0) throw new Error('ffmpeg failed. It has to be installed.');
    };
    ffmpeg(['-ss', '1', '-i', webm, '-vf', `${filters},palettegen=max_colors=64`, palette]);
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
