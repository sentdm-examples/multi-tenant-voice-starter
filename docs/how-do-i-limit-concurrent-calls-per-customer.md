# How do I limit concurrent calls per customer?

Give each customer its own Sent voice agent and set `limits.max_concurrent_calls` on it. Sent then turns the call over the limit away with the failure reason `agent_busy`, before the call reaches the agent and without trying the fallback number. This starter does that for every agent tenant, and it counts the same calls itself so that it can also hold a limit for calls it answers through the callback.

If one customer keeps using up all of your simultaneous phone lines, this is the fix: a limit on that customer's agent turns its extra calls away before they take a slot that another customer needs. It holds as long as the per customer limits add up to no more than your account cap, which the next section explains.

Platforms handle a per customer limit differently. Retell applies concurrency per workspace, with its own quota in each ([Retell concurrency](https://docs.retellai.com/deploy/concurrency)). Vapi measures concurrency at the subscription level, shared by all organizations in it ([Vapi call concurrency](https://docs.vapi.ai/calls/call-concurrency)). Twilio subaccounts segment each customer's use of Twilio ([subaccounts](https://www.twilio.com/docs/iam/api/subaccounts)). Those three pages were read on 2026-12-17, and [compare](compare.md) has the rest. On Sent, the limit lives on the customer's voice agent, as the first sentence says.

## The two limits you have to think about

| Limit | Set by | What happens over it |
| --- | --- | --- |
| The agent's `limits.max_concurrent_calls` | You, per agent. 1 up to the account cap, 10 when left out | `call.failed` with `agent_busy` |
| The account's concurrent call cap | Sent. Default 50, across every agent and in app call | `call.failed` with `concurrent_call_limit` |

The first is the per customer limit. The second is shared by every customer you have. If the per customer limits add up to more than the account cap, one busy customer can use slots another customer was promised. The console adds the tenant limits and shows the total next to `ACCOUNT_CALL_CAP`, and marks it when it is over.

## Set it when you create the agent

```bash
curl -X POST "https://api.sent.dm/v3/voice/agents" \
  -H "x-api-key: $SENT_API_KEY" \
  -H "x-profile-id: $TENANT_PROFILE_ID" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Maple Street Dental",
    "session_type": "text",
    "limits": { "max_call_seconds": 1800, "max_concurrent_calls": 2, "allowed_countries": ["US", "CA"] }
  }'
```

`x-profile-id` makes the agent belong to the customer's sender profile. Only an organization key may send it.

## Change it later

A `PATCH /v3/voice/agents/{id}` replaces `limits` whole, and the keys you leave out return to their defaults. Send all three keys every time:

```bash
curl -X PATCH "https://api.sent.dm/v3/voice/agents/$AGENT_ID" \
  -H "x-api-key: $SENT_API_KEY" \
  -H "x-profile-id: $TENANT_PROFILE_ID" \
  -H "Content-Type: application/json" \
  -d '{ "limits": { "max_call_seconds": 1800, "max_concurrent_calls": 4, "allowed_countries": ["US", "CA"] } }'
```

The change reaches calls that start after it. Calls already going keep the settings they started with.

## How the starter does it

- [`src/sent.ts`](../src/sent.ts) builds both requests. `updateAgent` always sends the whole `limits` object, and a test pins the exact body.
- [`src/tenants.ts`](../src/tenants.ts) pushes a limit change to Sent first and saves it only after Sent accepts it, so the console never shows a limit that Sent does not hold.
- [`src/sql-store.ts`](../src/sql-store.ts) counts the tenant's live calls inside a per tenant lock when the callback is asked about a call. Calls with an agent are counted too, because the webhooks tell the app about them.

## What the app counts

A call is live from its question or its `call.initiated` event until `call.completed` or `call.failed`. Events can arrive in any order and any of them can arrive twice, so the app records each event id once and never moves a call backwards. A call whose end event never arrives keeps its slot until Sent's record shows it ended or until it has gone stale after `max_call_seconds` plus five minutes. It never loses its slot because it looks quiet, since a connected call between two browser lines can read `INITIATED` at Sent for its whole length. When a question would be turned away at the limit, the app reads the tenant's recent calls from `GET /v3/voice/calls` first, and `Reconcile calls` does the same on demand. The tenant page marks which calls count and says why a call was turned away as busy.

Sent counts agent calls per agent. This app counts every call on the tenant's number, including calls the tenant's own app places. The two can differ by those calls.

## What was checked against real Sent

On 2026-12-15 a real agent accepted `limits.max_concurrent_calls` from 1 to 50 and refused 51 and above with `400` ("Must be 1 to 50."), so the account's cap on the value is 50, which is the default of `ACCOUNT_CALL_CAP`. A `PATCH` with a partial `limits` object returned the keys it left out to their defaults, as the docs say, so the app sends all three.

The `agent_busy` behaviour was seen on real calls on 2026-12-16: with Sent's limit at 1 and the app's at 3, a second agent leg came back `FAILED` with `agent_busy`. The account cap with `concurrent_call_limit` has not been seen on real calls, so place a few calls over the limit on a test number before you rely on it.

See also [How do I restrict calling countries per tenant?](how-do-i-restrict-calling-countries-per-tenant.md) and [features](features.md#limits).
