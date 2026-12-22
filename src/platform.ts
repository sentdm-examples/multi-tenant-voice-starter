import type { PlatformSetup, SetupItem } from '../lib/client/types';
import { type Config, webhookUrlFor } from './config';
import { errorMessage } from './errors';
import type { Sent } from './sent';

const CACHE_MS = 60_000;

// The checks the operator makes before creating tenants: the key, the public address, and the webhook that delivers every tenant's
// call events. The webhook is read from Sent without x-profile-id, so it describes the organization itself.
export function createPlatformSetup(deps: { sent: Sent; config: Config; now: () => number }) {
  const { sent, config, now } = deps;
  let cached: { at: number; webhook: SetupItem } | undefined;

  async function webhookItem(): Promise<SetupItem> {
    const label = 'Call webhook';
    if (!config.publicBaseUrl) return { key: 'webhook', label, state: 'pending', detail: 'Needs PUBLIC_BASE_URL first.', next: null };
    const url = webhookUrlFor(config.publicBaseUrl);
    const command = `npm run setup:webhook -- ${config.publicBaseUrl}`;
    try {
      const found = (await sent.organization.listWebhooks()).find((webhook) => webhook.url === url);
      if (!found) return { key: 'webhook', label, state: 'pending', detail: `Sent holds no webhook for ${url}.`, next: command };
      if (!found.active) return { key: 'webhook', label, state: 'blocked', detail: 'The webhook is turned off. Sent turns a webhook off when its deliveries keep failing. Turn it on in the Sent dashboard.', next: null };
      if (!found.eventTypes.includes('call')) return { key: 'webhook', label, state: 'blocked', detail: 'The webhook does not subscribe to the call event type.', next: command };
      if (!found.inheritable) {
        return { key: 'webhook', label, state: 'blocked', detail: 'The webhook is not inheritable, so it receives only the organization\'s own events and none of the tenants\' calls.', next: command };
      }
      return { key: 'webhook', label, state: 'done', detail: `Sent delivers call events of every sender profile to ${url}.`, next: null };
    } catch (err) {
      return { key: 'webhook', label, state: 'pending', detail: `Could not read the webhooks from Sent: ${errorMessage(err)}`, next: null };
    }
  }

  async function read(): Promise<PlatformSetup> {
    const items: SetupItem[] = [];
    items.push(
      config.sentApiKeySet
        ? { key: 'key', label: 'Organization API key', state: 'done', detail: config.sandbox ? 'Set. Sandbox mode is on, so Sent validates profile requests and creates nothing.' : 'Set.', next: null }
        : { key: 'key', label: 'Organization API key', state: 'blocked', detail: 'SENT_DM_API_KEY is not set.', next: 'Set SENT_DM_API_KEY in .env and restart.' },
    );
    items.push(
      config.publicBaseUrl
        ? { key: 'public_url', label: 'Public address', state: 'done', detail: `Sent posts call questions to ${config.publicBaseUrl}/voice/callback.`, next: null }
        : {
            key: 'public_url',
            label: 'Public address',
            state: 'blocked',
            detail: 'PUBLIC_BASE_URL is not set. Sent only calls addresses on a public host, so a tunnel is needed on a laptop.',
            next: 'Set PUBLIC_BASE_URL to the https address of this app and restart.',
          },
    );
    items.push(
      config.webhookSecrets.length > 0
        ? { key: 'webhook_secret', label: 'Webhook secret', state: 'done', detail: 'SENT_DM_WEBHOOK_SECRET is set.', next: null }
        : { key: 'webhook_secret', label: 'Webhook secret', state: 'pending', detail: 'Without it every webhook answers 503.', next: 'Run the webhook setup command and put the printed secret into SENT_DM_WEBHOOK_SECRET.' },
    );
    // In sandbox mode Sent holds no webhook, so it is not read.
    if (config.sandbox) {
      items.push({ key: 'webhook', label: 'Call webhook', state: 'pending', detail: 'Sandbox mode does not read the webhooks from Sent.', next: null });
    } else {
      if (!cached || now() - cached.at > CACHE_MS) cached = { at: now(), webhook: await webhookItem() };
      items.push(cached.webhook);
    }
    return { items, canCreateTenants: items.every((item) => item.key === 'webhook' || item.key === 'webhook_secret' || item.state !== 'blocked'), sandbox: config.sandbox };
  }

  return {
    read,
    refresh() {
      cached = undefined;
      return read();
    },
  };
}
