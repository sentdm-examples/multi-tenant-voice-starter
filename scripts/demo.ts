import { spawn as nodeSpawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { TenantSummary } from '../lib/client/types';
import { runDemoTraffic } from './demo-traffic';

// npm run demo: the whole app on this machine with no .env and no Sent account.
// It starts the offline mock of Sent and the app, creates the three demo tenants through the app's own API, places a few
// simulated calls, prints what happened and removes everything when it is stopped. The children get an explicit environment, so
// a .env file or a real key in the calling shell never reaches them.

export const DEFAULT_APP_PORT = 3000;
export const DEFAULT_MOCK_PORT = 4010;
export const OPERATOR_PASSWORD = 'operator-demo-passphrase';
export const MOCK_API_KEY = 'mock-api-key-for-the-offline-demo';
const HOST = '127.0.0.1';
const PORT_SEARCH_LIMIT = 50;
const HEALTH_TIMEOUT_MS = 180_000;
const HEALTH_INTERVAL_MS = 500;
const STOP_GRACE_MS = 5000;
const TAIL_LINES = 25;

// The only variables of the calling environment that reach the children. Everything else is dropped.
const PASS_THROUGH = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TERM', 'SystemRoot', 'ComSpec', 'PATHEXT'];

export class DemoError extends Error {}

export interface DemoOptions {
  production: boolean;
  verbose: boolean;
  help: boolean;
  // Ports given on the command line. They are used as they are, and the demo stops when one is taken. Null picks the first free port.
  appPort: number | null;
  mockPort: number | null;
  unknown: string[];
}

const portFlag = (argv: string[], name: string): number | null | 'invalid' => {
  const found = argv.find((arg) => arg.startsWith(`${name}=`));
  if (found === undefined) return null;
  const port = Number(found.slice(name.length + 1));
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 'invalid';
};

export function parseDemoArgs(argv: string[]): DemoOptions {
  const known = ['--production', '--verbose', '--help', '-h'];
  const appPort = portFlag(argv, '--app-port');
  const mockPort = portFlag(argv, '--mock-port');
  return {
    production: argv.includes('--production'),
    verbose: argv.includes('--verbose'),
    help: argv.includes('--help') || argv.includes('-h'),
    appPort: appPort === 'invalid' ? null : appPort,
    mockPort: mockPort === 'invalid' ? null : mockPort,
    unknown: argv.filter((arg) => !known.includes(arg) && !(arg.startsWith('--app-port=') && appPort !== 'invalid') && !(arg.startsWith('--mock-port=') && mockPort !== 'invalid')),
  };
}

export const USAGE = `Usage:
  npm run demo [-- --production] [-- --verbose] [-- --app-port=3100 --mock-port=4110]

Runs the app with no .env file and no Sent account. It starts the offline mock of Sent (npm run mock:sent)
and the app with a temporary database, creates three fictional tenants through the app, places a few simulated
calls and prints how each one was decided. Press Ctrl+C to stop both and delete the temporary files.

  --production   Run "next start" on an existing build (npm run build) instead of "next dev".
                 "npm run demo:production" builds first.
  --verbose      Show the output of the app and the mock while they run.
  --app-port=N   Use port N for the app and stop if it is taken. The end to end tests use it.
  --mock-port=N  The same for the mock.
  --help         Show this text.

The ports are 3000 for the app and 4010 for the mock. When one is taken and no port was given, the next free port is used.
No call is placed and nothing reaches Sent. A key set in your shell or in .env is never used.`;

// The first port from `start` up that is free and not in `taken`. `isFree` is injected so the search is testable.
export async function pickFreePort(start: number, isFree: (port: number) => Promise<boolean>, taken: readonly number[] = []): Promise<number> {
  for (let port = start; port < start + PORT_SEARCH_LIMIT && port <= 65535; port++) {
    if (taken.includes(port)) continue;
    if (await isFree(port)) return port;
  }
  throw new DemoError(`No free port found from ${start} to ${Math.min(start + PORT_SEARCH_LIMIT - 1, 65535)}. Free a port and run again.`);
}

export function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, HOST, () => server.close(() => resolve(true)));
  });
}

export interface DemoSecrets {
  sessionSecret: string;
  secretsKey: string;
  webhookSecret: string;
  operatorPassword: string;
}

export function generateSecrets(random: (bytes: number) => string = (bytes) => randomBytes(bytes).toString('base64')): DemoSecrets {
  return { sessionSecret: random(48), secretsKey: random(48), webhookSecret: `whsec_${random(24)}`, operatorPassword: OPERATOR_PASSWORD };
}

export interface DemoEnvInput extends DemoSecrets {
  appPort: number;
  mockPort: number;
  databasePath: string;
  // The calling environment. Only a short allow list of it is copied.
  base: NodeJS.ProcessEnv;
}

function passThrough(base: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of PASS_THROUGH) {
    const value = base[name];
    if (value !== undefined) out[name] = value;
  }
  return out;
}

export const appUrl = (port: number) => `http://${HOST}:${port}`;

// Every setting of .env.example is set here, some of them empty. Next.js fills a variable from .env only when it is
// not set at all, so an empty value here keeps a local .env out of the demo.
export function buildAppEnv(input: DemoEnvInput): Record<string, string> {
  return {
    ...passThrough(input.base),
    NEXT_TELEMETRY_DISABLED: '1',
    SENT_DM_API_KEY: MOCK_API_KEY,
    SENT_BASE_URL: `http://${HOST}:${input.mockPort}`,
    SENT_SANDBOX: 'false',
    SENT_DM_WEBHOOK_SECRET: input.webhookSecret,
    OPERATOR_PASSWORD: input.operatorPassword,
    SESSION_SECRET: input.sessionSecret,
    SECRETS_KEY: input.secretsKey,
    PLATFORM_NAME: 'Northwind Voice',
    PUBLIC_BASE_URL: appUrl(input.appPort),
    DEFAULT_MAX_CONCURRENT_CALLS: '5',
    DEFAULT_ALLOWED_COUNTRIES: 'US',
    DEFAULT_MAX_CALL_SECONDS: '3600',
    ACCOUNT_CALL_CAP: '50',
    PORT: String(input.appPort),
    TRUST_PROXY: '',
    DATABASE_PATH: input.databasePath,
    DATABASE_URL: '',
    POSTGRES_URL: '',
  };
}

export function buildMockEnv(input: DemoEnvInput): Record<string, string> {
  return {
    ...passThrough(input.base),
    MOCK_SENT_PORT: String(input.mockPort),
    MOCK_WEBHOOK_URL: `${appUrl(input.appPort)}/webhooks/sent`,
    MOCK_ACCOUNT_CALL_CAP: '50',
    SENT_DM_WEBHOOK_SECRET: input.webhookSecret,
  };
}

export interface DemoSummary {
  lines: string[];
  tenants: TenantSummary[];
}

export function bannerText(input: { appPort: number; mockPort: number; operatorPassword: string; production: boolean; summary?: DemoSummary }): string {
  const url = appUrl(input.appPort);
  const tenants = (input.summary?.tenants ?? [])
    .map((tenant) => {
      const countries = tenant.limits.allowedCountries?.join(', ') ?? 'every country';
      const calls = tenant.limits.maxConcurrentCalls;
      return `    ${tenant.name.padEnd(20)} ${(tenant.number ?? 'no number').padEnd(14)} ${(tenant.routing === 'agent' ? 'agent' : 'this app').padEnd(9)} max ${calls} ${calls === 1 ? 'call' : 'calls'} at once, ${countries}`;
    })
    .join('\n');
  const calls = (input.summary?.lines ?? []).map((line) => `    ${line}`).join('\n');
  return [
    '',
    'The demo is running.',
    '',
    `  Operator console   ${url}/operator`,
    `    password         ${input.operatorPassword}`,
    `  Platform setup     ${url}/operator/setup`,
    `  Mock Sent          ${appUrl(input.mockPort)}  (offline stand in, no call is placed)`,
    ...(tenants ? ['', '  Tenants', tenants] : []),
    ...(calls ? ['', '  Simulated calls, and how each one was decided', calls] : []),
    '',
    'Open a tenant in the console to see its limits, its live calls and the reason for each call that was turned away.',
    'To place more simulated calls, post to the mock, for example:',
    `  curl -s ${appUrl(input.mockPort)}/__mock/calls -d '{"number":"<a tenant number>","peer":"+442079460123","durationMs":5000}'`,
    '',
    'The password and the numbers are sample values for this demo only, not secrets.',
    input.production ? 'The app runs from the production build.' : 'The app runs in development mode, so a page compiles the first time it is opened.',
    'Press Ctrl+C to stop the demo and delete its temporary files.',
    '',
  ].join('\n');
}

// A process the demo started. `stop` ends it and resolves once it has exited.
export interface Proc {
  stop(): Promise<void>;
  // Resolves with the exit code when the process ends by itself or after stop.
  exited: Promise<number | null>;
}

export interface ProcSpec {
  label: string;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  onLine: (line: string) => void;
}

export type StartProc = (spec: ProcSpec) => Proc;

export function startProc(spec: ProcSpec): Proc {
  const child = nodeSpawn(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) {
    let pending = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) spec.onLine(line);
    });
    stream.on('end', () => {
      if (pending) spec.onLine(pending);
    });
  }
  const exited = new Promise<number | null>((resolve) => {
    child.once('error', (err) => {
      spec.onLine(`could not start: ${err.message}`);
      resolve(null);
    });
    child.once('exit', (code) => resolve(code));
  });
  let done = false;
  void exited.then(() => {
    done = true;
  });
  return {
    exited,
    async stop() {
      if (done) return;
      child.kill('SIGTERM');
      const timer = setTimeout(() => {
        if (!done) child.kill('SIGKILL');
      }, STOP_GRACE_MS);
      await exited;
      clearTimeout(timer);
    },
  };
}

export interface HealthDeps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

// Polls `url` until it answers with a 2xx status, `failed` settles, or the time is up.
export async function waitUntilHealthy(url: string, deps: HealthDeps, failed: Promise<unknown>, headers: Record<string, string> = {}, timeoutMs = HEALTH_TIMEOUT_MS): Promise<'healthy' | 'failed' | 'timeout'> {
  let dead = false;
  void failed.then(() => {
    dead = true;
  });
  const deadline = deps.now() + timeoutMs;
  while (!dead) {
    try {
      const response = await deps.fetch(url, { headers, signal: AbortSignal.timeout(2000) });
      if (response.ok) return 'healthy';
    } catch {
      // Not up yet.
    }
    if (deps.now() >= deadline) return 'timeout';
    await deps.sleep(HEALTH_INTERVAL_MS);
  }
  return 'failed';
}

export interface DemoDeps {
  rootDir: string;
  baseEnv: NodeJS.ProcessEnv;
  startProc: StartProc;
  makeTempDir: () => Promise<string>;
  removeDir: (dir: string) => Promise<void>;
  isPortFree: (port: number) => Promise<boolean>;
  // Creates the demo tenants through the running app and places the simulated calls.
  traffic: (input: { appUrl: string; mockUrl: string; operatorPassword: string }) => Promise<DemoSummary>;
  hasProductionBuild: () => boolean;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  random?: (bytes: number) => string;
  // Registers the handler for SIGINT and SIGTERM. Returns a function that removes it.
  onSignal: (handler: () => void) => () => void;
  log: (line: string) => void;
  error: (line: string) => void;
}

export async function runTraffic(input: { appUrl: string; mockUrl: string; operatorPassword: string }): Promise<DemoSummary> {
  return runDemoTraffic({ fetch, ...input, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), log: console.log });
}

export function realDeps(): DemoDeps {
  return {
    rootDir: join(dirname(new URL(import.meta.url).pathname), '..'),
    baseEnv: process.env,
    startProc,
    makeTempDir: () => mkdtemp(join(tmpdir(), 'voice-demo-')),
    removeDir: (dir) => rm(dir, { recursive: true, force: true }),
    isPortFree,
    traffic: runTraffic,
    hasProductionBuild: () => existsSync(join(dirname(new URL(import.meta.url).pathname), '..', '.next', 'BUILD_ID')),
    fetch,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
    onSignal(handler) {
      process.on('SIGINT', handler);
      process.on('SIGTERM', handler);
      return () => {
        process.off('SIGINT', handler);
        process.off('SIGTERM', handler);
      };
    },
    log: console.log,
    error: console.error,
  };
}

// Returns the exit code. Resolves after a signal or when a child ends by itself, with everything cleaned up.
export async function runDemo(argv: string[], deps: DemoDeps): Promise<number> {
  const options = parseDemoArgs(argv);
  if (options.help) {
    deps.log(USAGE);
    return 0;
  }
  if (options.unknown.length > 0) {
    deps.error(`Unknown option: ${options.unknown.join(' ')}\n\n${USAGE}`);
    return 1;
  }
  if (options.production && !deps.hasProductionBuild()) {
    deps.error('There is no production build. Run "npm run build" first, or use "npm run demo:production", which builds and then starts the demo.');
    return 1;
  }

  const procs: Proc[] = [];
  let tempDir: string | undefined;
  let stopping = false;
  let stopSignal: () => void = () => {};
  const signalled = new Promise<void>((resolve) => {
    stopSignal = resolve;
  });
  const removeSignal = deps.onSignal(() => {
    if (!stopping) deps.log('\nStopping the demo.');
    stopSignal();
  });

  const cleanup = async () => {
    stopping = true;
    removeSignal();
    await Promise.all(procs.map((proc) => proc.stop()));
    if (tempDir) await deps.removeDir(tempDir);
  };

  const tails = new Map<string, string[]>();
  const lineHandler = (label: string) => (line: string) => {
    if (!line.trim()) return;
    const tail = tails.get(label) ?? [];
    tail.push(line);
    if (tail.length > TAIL_LINES) tail.shift();
    tails.set(label, tail);
    if (options.verbose && !stopping) deps.log(`[${label}] ${line}`);
  };
  const printTail = (label: string) => {
    const tail = tails.get(label) ?? [];
    if (tail.length > 0) deps.error(`Last output of the ${label}:\n${tail.map((line) => `  ${line}`).join('\n')}`);
  };

  try {
    const exactPort = async (port: number, what: string): Promise<number> => {
      if (!(await deps.isPortFree(port))) throw new DemoError(`Port ${port} for the ${what} is in use. Free it or give another port.`);
      return port;
    };
    const appPort = options.appPort === null ? await pickFreePort(DEFAULT_APP_PORT, deps.isPortFree) : await exactPort(options.appPort, 'app');
    const mockPort = options.mockPort === null ? await pickFreePort(DEFAULT_MOCK_PORT, deps.isPortFree, [appPort]) : await exactPort(options.mockPort, 'mock');
    if (mockPort === appPort) throw new DemoError('The app and the mock need different ports.');
    tempDir = await deps.makeTempDir();
    const secrets = generateSecrets(deps.random);
    const input: DemoEnvInput = { ...secrets, appPort, mockPort, databasePath: join(tempDir, 'demo.db'), base: deps.baseEnv };
    const appEnv = buildAppEnv(input);

    deps.log(`Starting the offline mock of Sent on port ${mockPort}.`);
    const mock = deps.startProc({
      label: 'mock',
      command: process.execPath,
      args: ['--import', 'tsx', join(deps.rootDir, 'scripts', 'mock-sent.ts')],
      cwd: deps.rootDir,
      env: buildMockEnv(input),
      onLine: lineHandler('mock'),
    });
    procs.push(mock);

    deps.log(`Starting the app on port ${appPort} (${options.production ? 'next start' : 'next dev'}). The first start can take a little while.`);
    const next = join(deps.rootDir, 'node_modules', 'next', 'dist', 'bin', 'next');
    const app = deps.startProc({
      label: 'app',
      command: process.execPath,
      args: [next, options.production ? 'start' : 'dev', '-p', String(appPort), '-H', HOST],
      cwd: deps.rootDir,
      env: appEnv,
      onLine: lineHandler('app'),
    });
    procs.push(app);

    // A child that ends by itself or a signal stops the wait.
    const ended = Promise.race([mock.exited.then((code) => ({ who: 'mock', code })), app.exited.then((code) => ({ who: 'app', code })), signalled.then(() => ({ who: 'signal', code: 0 }))]);
    const health: HealthDeps = { fetch: deps.fetch, sleep: deps.sleep, now: deps.now };

    const mockState = await waitUntilHealthy(`${appUrl(mockPort)}/v3/me`, health, ended, { 'x-api-key': MOCK_API_KEY });
    const appState = mockState === 'healthy' ? await waitUntilHealthy(`${appUrl(appPort)}/healthz`, health, ended) : mockState;

    if (appState !== 'healthy') {
      const first = await Promise.race([ended, Promise.resolve(undefined)]);
      if (first?.who === 'signal') {
        await cleanup();
        return 0;
      }
      if (appState === 'timeout') deps.error('The demo did not become ready in time.');
      else deps.error(`The ${first?.who ?? 'app'} stopped before the demo was ready.`);
      printTail('mock');
      printTail('app');
      if (!options.verbose) deps.error('Run again with "npm run demo -- --verbose" to see the output as it happens.');
      await cleanup();
      return 1;
    }

    deps.log('Creating three sample tenants through the app and placing simulated calls.');
    let summary: DemoSummary | undefined;
    try {
      summary = await deps.traffic({ appUrl: appUrl(appPort), mockUrl: appUrl(mockPort), operatorPassword: secrets.operatorPassword });
    } catch (err) {
      deps.error(`The sample tenants could not be created: ${err instanceof Error ? err.message : String(err)}`);
      printTail('mock');
      printTail('app');
      await cleanup();
      return 1;
    }

    deps.log(bannerText({ appPort, mockPort, operatorPassword: secrets.operatorPassword, production: options.production, summary }));
    const result = await ended;
    if (result.who !== 'signal') {
      deps.error(`The ${result.who} stopped unexpectedly (exit code ${result.code}).`);
      printTail(result.who);
      await cleanup();
      return 1;
    }
    await cleanup();
    return 0;
  } catch (err) {
    deps.error(err instanceof Error ? err.message : String(err));
    await cleanup();
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await runDemo(process.argv.slice(2), realDeps()));
}
