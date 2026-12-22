# How do I handle duplicate call webhooks?

Deduplicate on the webhook id header, which is the same on every attempt at an event, and group a call's events by `payload.call_id`. This starter inserts the event id into a `seen_events` table with `ON CONFLICT DO NOTHING` and applies the event in the same transaction, so a second delivery changes nothing.

## What the starter does

1. Verify the signature first. A request that fails it gets `401` and never reaches the store. See [How do I verify a signed voice callback in Node?](how-do-i-verify-a-signed-voice-callback-in-node.md).
2. Insert the event id. If the insert changed no row, the event was already applied: answer `200` with `duplicate: true` and stop.
3. Apply the event. A call never moves backwards, so a `call.completed` that arrives before `call.answered` still ends as completed.
4. Answer `200` for any signed event you can read or do not need, including one that belongs to no tenant, which is recorded and not applied. An error status makes Sent retry and, when deliveries keep failing, can turn the webhook off ([FAQ](faq.md)). Answer `500` only when you could not store the event, so that Sent sends it again.

A test delivers the same event three times and checks that the call and its price are counted once. A call whose end event never arrives keeps counting until Sent's record shows it ended, which the app reads when a question would be turned away at the limit, or until it has gone stale after `max_call_seconds` plus five minutes. `Reconcile calls` reads `GET /v3/voice/calls` on demand.

See [`src/webhook.ts`](../src/webhook.ts) and [`src/sql-store.ts`](../src/sql-store.ts).
