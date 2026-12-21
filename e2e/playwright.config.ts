import { defineConfig, devices } from '@playwright/test';
import { APP_PORT, APP_URL, AUTH_APP_PORT, AUTH_APP_URL, AUTH_MOCK_PORT, MOCK_PORT, STORAGE_STATE } from './env';

// The end to end suite drives the offline demo (the app and the mock of Sent) in real browsers. Each run starts the demo on fixed
// ports with an empty temporary database and stops it afterwards. Nothing reaches Sent: the demo has no key, and the suite blocks
// every request that is not for 127.0.0.1.
//
//   npm run e2e          every project, headless
//   npm run e2e:headed   Chromium in a window, slowed down so a person can watch each step
//
// E2E_BROWSERS=chromium,firefox limits the projects. E2E_SMOKE_ONLY=1 runs only the tests tagged @smoke on Firefox, WebKit and the phone.

const headed = process.argv.includes('--headed');
const slowMo = Number(process.env.E2E_SLOW ?? (headed ? 350 : 0));
const only = (process.env.E2E_BROWSERS ?? '').split(',').filter(Boolean);
const smoke = process.env.E2E_SMOKE_ONLY === '1' ? { grep: /@smoke/ } : {};
const desktop = { viewport: { width: 1280, height: 800 }, launchOptions: { slowMo } };
const shared = { testDir: './specs', testIgnore: /auth-lockout\.spec\.ts/, dependencies: ['setup'], use: { storageState: STORAGE_STATE } };

const projects = [
  // channel chromium is the full browser in its new headless mode. The default headless shell reports every notification permission as denied.
  { name: 'chromium', ...shared, use: { ...devices['Desktop Chrome'], ...desktop, channel: 'chromium' as const, storageState: STORAGE_STATE } },
  { name: 'firefox', ...shared, ...smoke, use: { ...devices['Desktop Firefox'], ...desktop, storageState: STORAGE_STATE } },
  { name: 'webkit', ...shared, ...smoke, use: { ...devices['Desktop Safari'], ...desktop, storageState: STORAGE_STATE } },
  // A phone sized window on Chromium: 390 by 844, with touch.
  { name: 'phone', ...shared, ...smoke, use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, channel: 'chromium' as const, storageState: STORAGE_STATE } },
].filter((project) => only.length === 0 || only.includes(project.name));

const demo = (app: number, mock: number) => ({
  command: `npx tsx scripts/demo.ts --production --app-port=${app} --mock-port=${mock}`,
  cwd: '..',
  env: { FORCE_COLOR: '0' },
  wait: { stdout: /The demo is running/ },
  timeout: 240_000,
  reuseExistingServer: false,
  stdout: 'ignore' as const,
  stderr: 'pipe' as const,
  gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 10_000 },
});

export default defineConfig({
  testDir: './specs',
  outputDir: './test-results',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 3 : undefined,
  reporter: process.env.CI ? [['list'], ['github'], ['html', { outputFolder: './report', open: 'never' }]] : [['list'], ['html', { outputFolder: './report', open: 'never' }]],
  use: {
    baseURL: APP_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    launchOptions: { slowMo },
  },
  projects: [
    { name: 'setup', testDir: './specs', testMatch: /auth\.setup\.ts/, use: { ...devices['Desktop Chrome'] } },
    ...projects,
    // The sign in lockout shares the first window of failed attempts with every sign in, so it has a demo of its own.
    { name: 'auth', testDir: './specs', testMatch: /auth-lockout\.spec\.ts/, use: { ...devices['Desktop Chrome'], ...desktop, baseURL: AUTH_APP_URL } },
  ],
  webServer: [demo(APP_PORT, MOCK_PORT), demo(AUTH_APP_PORT, AUTH_MOCK_PORT)],
});
