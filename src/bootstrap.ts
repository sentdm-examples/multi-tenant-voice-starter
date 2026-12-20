import SentDm from '@sentdm/sentdm';
import { type Api, createApi } from './api';
import { createCallback } from './callback';
import { createLiveSync } from './live-sync';
import { type Config, ConfigError, configWarnings, loadConfig, VERCEL_DATABASE_MESSAGE } from './config';
import { errorMessage } from './errors';
import { createSecretBox } from './secrets';
import { createSent, type Sent } from './sent';
import { createSessionCodec, type SessionCodec } from './sessions';
import { openStore, type Store } from './store';
import { createTenants } from './tenants';
import { createWebhook } from './webhook';

export class StartupError extends Error {}

export interface Runtime {
  config: Config;
  store: Store;
  sent: Sent;
  sessions: SessionCodec;
  api: Api;
  callback: (req: Request) => Promise<Response>;
  webhook: (req: Request) => Promise<Response>;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  try {
    return loadConfig(env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    const problems = err.problems.map((p) => `  - ${p}`).join('\n');
    throw new StartupError(`Cannot start, fix the configuration:\n${problems}\n\nSee .env.example for every setting.`);
  }
}

export function startupNotices(config: Config): string[] {
  const notices = configWarnings(config).map((warning) => `Warning: ${warning}`);
  if (config.sandbox) {
    notices.push('Sandbox mode is on: Sent validates profile requests and creates nothing, and agents and numbers are simulated here. Set SENT_SANDBOX=false to create real ones.');
  }
  return notices;
}

export async function createRuntime(env: NodeJS.ProcessEnv = process.env): Promise<Runtime> {
  const config = readConfig(env);
  if (env.VERCEL && !config.databaseUrl) throw new StartupError(VERCEL_DATABASE_MESSAGE);

  let store: Store;
  try {
    store = await openStore(config);
  } catch (err) {
    const target = config.databaseUrl ? 'DATABASE_URL' : config.databasePath;
    throw new StartupError(`Cannot open the database at ${target}: ${errorMessage(err)}. Check the setting and that the database is reachable and writable.`);
  }

  for (const notice of startupNotices(config)) console.warn(notice);

  const sent = createSent(config, new SentDm({ apiKey: env.SENT_DM_API_KEY, timeout: 15_000 }));
  const secretBox = createSecretBox(config.secretsKey);
  const now = Date.now;
  const tenants = createTenants({ store, sent, config, secretBox, now });
  return {
    config,
    store,
    sent,
    sessions: createSessionCodec(config.sessionSecret, config.operatorPassword),
    api: createApi({ store, sent, tenants, config, now }),
    // Sandbox mode has no real calls to read back from Sent.
    callback: createCallback({ store, secretBox, config, now, liveSync: config.sandbox ? undefined : createLiveSync({ store, sent, now }) }),
    webhook: createWebhook({ store, config, now }),
  };
}
