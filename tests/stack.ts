import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import SentDm from '@sentdm/sentdm';
import { createCallback } from '../src/callback';
import { createLiveSync, type LiveSyncOptions } from '../src/live-sync';
import { createSecretBox } from '../src/secrets';
import { createSent } from '../src/sent';
import { createTenants } from '../src/tenants';
import { createWebhook } from '../src/webhook';
import { type MockOptions, type MockSent, startMock } from '../scripts/mock-sent';
import { SECRETS_KEY, testConfig, WEBHOOK_SECRET } from './helpers';
import { openTestStore } from './store-open';
import type { Config } from '../src/config';

// The whole platform on real HTTP: the app handlers behind a local server, the real Sent SDK client, and the mock of Sent that
// posts signed callbacks and webhooks to the app. Used to test what the unit tests cannot: that the two sides agree on the wire.

async function toRequest(req: IncomingMessage, base: string): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name, value);
  return new Request(`${base}${req.url}`, { method: req.method, headers, body: req.method === 'GET' ? undefined : Buffer.concat(chunks) });
}

export interface Stack {
  mock: MockSent;
  app: Server;
  appUrl: string;
  store: Awaited<ReturnType<typeof openTestStore>>['store'];
  config: Config;
  tenants: ReturnType<typeof createTenants>;
  secretBox: ReturnType<typeof createSecretBox>;
  clock: { skewMs: number };
  place(body: Record<string, unknown>): Promise<Record<string, unknown>>;
  settle(ms?: number): Promise<void>;
  close(): Promise<void>;
}

// `sync` tunes the read of Sent's calls that the callback makes at the limit. The answer is not reused by default, so a test sees every read.
export async function startStack(overrides: Partial<Config> = {}, mockOptions: Partial<MockOptions> = {}, sync: LiveSyncOptions = { cacheMs: 0 }): Promise<Stack> {
  const { store, close } = await openTestStore();
  const clock = { skewMs: 0 };
  const now = () => Date.now() + clock.skewMs;
  const handlers: { callback?: (req: Request) => Promise<Response>; webhook?: (req: Request) => Promise<Response> } = {};
  const app = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
      const request = await toRequest(req, base);
      const handler = req.url === '/voice/callback' ? handlers.callback : req.url === '/webhooks/sent' ? handlers.webhook : undefined;
      if (!handler) {
        res.writeHead(404).end();
        return;
      }
      const response = await handler(request);
      res.writeHead(response.status, { 'content-type': 'application/json' });
      res.end(await response.text());
    })();
  });
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  const appUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  const mock = await startMock({ port: 0, webhookUrl: `${appUrl}/webhooks/sent`, webhookSecret: WEBHOOK_SECRET, now, ...mockOptions });
  const config = testConfig({ publicBaseUrl: appUrl, ...overrides });
  const secretBox = createSecretBox(SECRETS_KEY);
  const sent = createSent(config, new SentDm({ apiKey: 'mock-key', baseURL: mock.url, maxRetries: 0, timeout: 10_000 }));
  let n = 0;
  const tenants = createTenants({ store, sent, config, secretBox, now, random: () => `stack-tenant-${++n}` });
  handlers.callback = createCallback({ store, secretBox, config, now, liveSync: createLiveSync({ store, sent, now }, sync) });
  handlers.webhook = createWebhook({ store, config, now });

  return {
    mock,
    app,
    appUrl,
    store,
    config,
    tenants,
    secretBox,
    clock,
    async place(body) {
      const response = await fetch(`${mock.url}/__mock/calls`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return (await response.json()) as Record<string, unknown>;
    },
    // Calls end on timers in the mock, and each end posts a webhook. This waits for them.
    settle: (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms)),
    async close() {
      await mock.close();
      app.closeAllConnections();
      await new Promise<void>((resolve) => app.close(() => resolve()));
      await close();
    },
  };
}
