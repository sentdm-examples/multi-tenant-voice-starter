# How do I verify a signed voice callback in Node?

Compute HMAC-SHA256 over `{webhook id}.{timestamp}.{raw body}` with the base64 decoded part of the secret after `whsec_`, compare the result with each `v1,` value in the signature header in constant time, and reject a timestamp more than five minutes from your clock. Hash the bytes that arrived, never re-serialized JSON. This starter does it in `src/signature.ts`, and its tests include a published Standard Webhooks vector.

## The headers

| Where | Id | Timestamp | Signature |
| --- | --- | --- | --- |
| A question Sent posts to a number's callback URL | `X-Webhook-ID` | `X-Webhook-Timestamp` | `X-Webhook-Signature` |
| A `call.*` webhook, version 2 | `webhook-id` | `webhook-timestamp` | `webhook-signature` |
| A `call.*` webhook, version 1 | `X-Webhook-ID` | `X-Webhook-Timestamp` | `X-Webhook-Signature`. Deduplicate on a SHA-256 of the webhook id, the timestamp and the raw body, because `X-Webhook-Event-ID` is not signed |

The signature header can hold several `v1,` values separated by spaces. One match is enough.

## The check

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
const expected = 'v1,' + createHmac('sha256', key)
  .update(`${id}.${timestamp}.`).update(rawBody).digest('base64');
const ok = signature.split(/\s+/).some((candidate) =>
  candidate.length === expected.length &&
  timingSafeEqual(Buffer.from(candidate), Buffer.from(expected)));
```

Then check the timestamp: `Math.abs(Date.now() / 1000 - Number(timestamp)) <= 300`.

## Where it goes wrong

- **The body was parsed first.** In a Next.js route handler, read `await request.arrayBuffer()` and hash that. Re-serializing parsed JSON changes the bytes.
- **Wrong secret.** Sent signs each question with the secret of the number that owns the call, so pick the secret by the number. The organization's webhook delivers the events of every profile signed with one secret. See [the FAQ](faq.md).
- **Clock skew.** A server clock more than five minutes off rejects every request.
- **Slow answer.** Sent allows 2.5 seconds per attempt for the callback. Read only your database in the handler.

See [`src/signature.ts`](../src/signature.ts) and, for what happens after the check, [How do I handle duplicate call webhooks?](how-do-i-handle-duplicate-call-webhooks.md).
