import { createHmac, timingSafeEqual } from 'node:crypto';

export const REPLAY_WINDOW_SECONDS = 300;
const MAX_CANDIDATES = 10;

export interface SignatureHeaders {
  // The value the signature covers. For a version 2 webhook it is also the event id.
  signedId: string;
  timestamp: string;
  signature: string;
}

const read = (headers: Headers, name: string) => headers.get(name)?.trim() ?? '';

// The Standard Webhooks headers of a version 2 webhook, or the X-Webhook headers of a version 1 webhook.
// `eventId` is what to deduplicate on: webhook-id on version 2, X-Webhook-Event-ID on version 1.
export function webhookHeaders(headers: Headers): (SignatureHeaders & { eventId: string }) | null {
  const v2 = { signedId: read(headers, 'webhook-id'), timestamp: read(headers, 'webhook-timestamp'), signature: read(headers, 'webhook-signature') };
  if (v2.signedId && v2.timestamp && v2.signature) return { ...v2, eventId: v2.signedId };
  const v1 = { signedId: read(headers, 'x-webhook-id'), timestamp: read(headers, 'x-webhook-timestamp'), signature: read(headers, 'x-webhook-signature') };
  const eventId = read(headers, 'x-webhook-event-id');
  if (v1.signedId && v1.timestamp && v1.signature && eventId) return { ...v1, eventId };
  return null;
}

// The headers of a question Sent posts to a voice number's callback URL.
export function callbackHeaders(headers: Headers): SignatureHeaders | null {
  const found = { signedId: read(headers, 'x-webhook-id'), timestamp: read(headers, 'x-webhook-timestamp'), signature: read(headers, 'x-webhook-signature') };
  return found.signedId && found.timestamp && found.signature ? found : null;
}

function keyOf(secret: string): Buffer {
  return Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
}

// HMAC-SHA256 over `{id}.{timestamp}.{raw body}` with the base64 decoded secret, as `v1,{base64}`.
export function signPayload(rawBody: Buffer | string, signedId: string, timestamp: string, secret: string): string {
  const body = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  return `v1,${createHmac('sha256', keyOf(secret)).update(`${signedId}.${timestamp}.`).update(body).digest('base64')}`;
}

// True when one of the space separated `v1,` signatures matches for one of the secrets, and the timestamp is within five
// minutes of the clock. The body is hashed as the bytes that arrived, never re-serialized. Several secrets are accepted
// so that a secret can be rotated without dropping deliveries.
export function verifySignature(rawBody: Buffer, headers: SignatureHeaders, secrets: string | readonly string[], nowSeconds = Date.now() / 1000): boolean {
  const list = (typeof secrets === 'string' ? [secrets] : secrets).filter((secret) => secret !== '');
  if (list.length === 0 || !headers.signedId || !headers.timestamp || !headers.signature) return false;
  if (!/^\d{1,12}$/.test(headers.timestamp)) return false;
  if (Math.abs(nowSeconds - Number(headers.timestamp)) > REPLAY_WINDOW_SECONDS) return false;
  const candidates = headers.signature.trim().split(/\s+/).slice(0, MAX_CANDIDATES);
  let matched = false;
  for (const secret of list) {
    const expected = Buffer.from(signPayload(rawBody, headers.signedId, headers.timestamp, secret));
    for (const candidate of candidates) {
      const received = Buffer.from(candidate);
      if (received.length === expected.length && timingSafeEqual(received, expected)) matched = true;
    }
  }
  return matched;
}
