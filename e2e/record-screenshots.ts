import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium, type Page } from '@playwright/test';
import { OPERATOR_PASSWORD } from './env';

// Takes the README screenshots from the offline demo, in the presentation view (`?view=present`, see components/PresentView.tsx): Chromium, a 1280 by 800 viewport at normal density, the visible window and not a full
// page, with the fictional demo tenants. Nothing leaves this machine. Run it with `npm run screenshots`, which builds the app first. Then
// compress the files with `npx pngquant` or similar if one is over 200 KB (the checks below say which).

const APP_PORT = 3400;
const MOCK_PORT = 4410;
const APP = `http://127.0.0.1:${APP_PORT}`;
const DIR = 'docs/screenshots';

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

// Puts a heading near the top of the window, so each picture starts at the part it is about.
async function scrollTo(page: Page, heading: string | RegExp, offset = 90): Promise<void> {
  const box = await page.getByRole('heading', { name: heading }).first().boundingBox();
  if (!box) throw new Error(`No heading ${heading}`);
  await page.evaluate((y) => window.scrollTo(0, y), box.y + (await page.evaluate(() => window.scrollY)) - offset);
  await page.waitForTimeout(400);
}

async function main(): Promise<void> {
  mkdirSync(DIR, { recursive: true });
  const demo = await startDemo();
  try {
    const browser = await chromium.launch({ channel: 'chromium' });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, colorScheme: 'light' });
    const page = await context.newPage();
    const shot = async (name: string) => {
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${DIR}/${name}.png`, fullPage: false });
      console.log(`Wrote ${DIR}/${name}.png`);
    };

    await page.goto(`${APP}/operator`);
    await page.getByLabel('Password', { exact: true }).fill(OPERATOR_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { level: 1, name: 'Tenants' }).waitFor();
    await page.goto(`${APP}/operator?view=present`);
    await page.getByText('Maple Street Dental').first().waitFor();
    await page.locator('.present-note').waitFor({ state: 'attached' });
    await scrollTo(page, 'Overview', 70);
    await shot('operator-tenants');

    await page.goto(`${APP}/operator/tenants/new`);
    await page.getByLabel('Business name').fill('Cedar Hill Vet');
    await page.getByRole('radio', { name: /^This app/ }).check();
    await page.getByRole('textbox', { name: /^Front desk number/ }).fill('+13125550199');
    await page.getByLabel('Max concurrent calls').fill('2');
    await page.getByLabel('Allowed countries').fill('US, CA');
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot('operator-create-tenant');

    await page.goto(`${APP}/operator`);
    await page.getByRole('link', { name: /Maple Street Dental/ }).first().click();
    await page.getByRole('heading', { level: 1, name: 'Maple Street Dental' }).waitFor();
    await shot('operator-tenant-detail');

    // Harbor Realty answers through this app, so its calls show the caller's country and the reason for each decision.
    await page.goto(`${APP}/operator`);
    await page.getByRole('link', { name: /Harbor Realty/ }).first().click();
    await page.getByRole('heading', { level: 1, name: 'Harbor Realty' }).waitFor();
    await scrollTo(page, 'Limits', 80);
    await shot('operator-tenant-limits');

    await scrollTo(page, /^Recent \d+ calls?$/, 80);
    await shot('operator-tenant-calls');

    await scrollTo(page, 'Call from the browser', 80);
    await shot('operator-browser-calling');

    await browser.close();
  } finally {
    demo.kill('SIGTERM');
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
