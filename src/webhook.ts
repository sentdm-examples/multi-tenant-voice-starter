import type { Config } from './config';
import { parseCallEvent } from './call-events';
import { HttpError, json, readBytes } from './http';
import { verifySignature, webhookHeaders } from './signature';
import type { Store } from './store';

// The webhook endpoint for `call` events. One organization webhook with is_inheritable delivers the events of every tenant's
// sender profile here, and payload.account_id says whose event it is. The handler answers 200 for anything it has handled or
// chooses to ignore, because an error status makes Sent retry and, when deliveries keep failing, can turn the webhook off.
// Only a failure to store the event answers 500, so that Sent delivers it again.

export interface WebhookDeps {
  store: Store;
  config: Pick<Config, 'webhookSecrets'>;
  now: () => number;
}

export function createWebhook(deps: WebhookDeps): (req: Request) => Promise<Response> {
  const { store, config, now } = deps;

  return async (req) => {
    if (config.webhookSecrets.length === 0) return json({ error: 'The webhook secret is not configured.' }, 503);
    let raw: Buffer;
    try {
      raw = await readBytes(req);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      throw err;
    }
    const headers = webhookHeaders(req.headers, raw);
    if (!headers) return json({ error: 'The signature headers are missing.' }, 400);
    if (!verifySignature(raw, headers, config.webhookSecrets, now() / 1000)) return json({ error: 'Invalid signature' }, 401);

    let body: unknown;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      return json({ ok: true, ignored: 'not json' });
    }
    const at = new Date(now());
    const parsed = parseCallEvent(body, at);
    if (!parsed) return json({ ok: true, ignored: 'not a call event this app uses' });

    const unattributed = async (reason: string) => {
      await store.recordUnattributed({ eventId: headers.eventId, accountId: parsed.accountId, event: parsed.event.event, receivedAt: at.toISOString(), reason, body: raw.toString('utf8') });
      return json({ ok: true, attributed: false, reason });
    };

    // The profile id names the tenant. Nothing else in the body does.
    const tenant = await store.getTenantByProfile(parsed.accountId);
    if (!tenant) return unattributed('no tenant has this sender profile');
    // The number in the event has to be the tenant's own. An event that names a profile and a number of two tenants is not applied to either.
    if (tenant.number !== parsed.event.number) return unattributed('the number is not this tenant\'s');

    const outcome = await store.applyCallEvent(headers.eventId, tenant.id, parsed.event, at);
    return json({ ok: true, attributed: true, duplicate: outcome === 'duplicate' });
  };
}
