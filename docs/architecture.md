# Architecture

This page explains how one Sent organization serves many tenants, which part of the app decides what, and where each rule is enforced. The file names are real: every statement here can be checked in the code.

<p align="center">
  <img src="flow.svg" alt="A caller dials a tenant's number. Sent hands the call to the tenant's voice agent or posts a signed question to the callback endpoint. The callback decides from the store and answers. Signed call webhooks update the live call count. The operator console reads the store and calls the Sent API with the organization key and x-profile-id." width="100%">
</p>

## One tenant is one sender profile with three things attached

A tenant is a row in the `tenants` table and a sender profile at Sent. The profile id is the tenant's identity everywhere:

- Every voice request for the tenant carries `x-profile-id: <profile id>` together with the organization key. [`src/sent.ts`](../src/sent.ts) is the only file that imports the Sent SDK, and it hands tenant code a `ProfileApi` whose profile id is fixed when it is created. A caller cannot make a voice request for a tenant without the header, and a test pins this for every method.
- Every webhook carries `payload.account_id`, which is the profile id of the tenant the event belongs to. [`src/webhook.ts`](../src/webhook.ts) maps it to the tenant.
- The tenant owns a voice agent (`agent_id`), a voice number and a set of limits. Nothing is shared between tenants except the organization key, the billing the operator chose and the Sent account's own caps.

| Piece | Where it lives at Sent | Created by |
| --- | --- | --- |
| Sender profile | `POST /v3/sender-profiles` | `createProfile` in `src/sent.ts` |
| Voice agent | `POST /v3/voice/agents` with `x-profile-id` | `createAgent`, agent tenants only |
| Voice number and callback secret | `POST /v3/channels/voice` with `x-profile-id`, `callback_url` and `agent_id` | `addVoiceNumber` |
| Limits | `limits.max_concurrent_calls`, `limits.allowed_countries`, `limits.max_call_seconds` on the agent | `createAgent` and `updateAgent` |

## Two ways a call is answered

A tenant is created with `routing` set to `agent` or `callback`.

| Routing | `agent` | `callback` |
| --- | --- | --- |
| Who answers | The tenant's voice agent. The number is bound to it with `agent_id` | This app. Sent posts a signed `call.request` question and follows the answer |
| Where the limits are enforced | By Sent on the agent, and by this app on every question it is asked | By this app on every question |
| What an allowed call does | The agent takes it. A desk number is the agent's only transfer target and its fallback | The call rings the tenant's desk with a `connectToNumber` answer |
| What the app writes at Sent | A profile, an agent, a number bound to the agent | A profile and a number with a callback URL |

Sent's docs say that a number bound to an agent is not asked: the agent takes the call, and only calls the tenant's own app places from the number reach the callback. That is why an agent tenant still has a callback URL. Calls the tenant's app places, with a voice token bound to the number, go through the callback and are held to the same limits.

## The callback decides in four steps

[`src/callback.ts`](../src/callback.ts) answers `POST /voice/callback`. Sent waits 2.5 seconds per attempt and retries once, so the handler reads only the database and makes no network request.

1. Read the raw bytes of the body, parse the `number` and look up the tenant that owns it.
2. Open the tenant's sealed callback secret and verify `X-Webhook-Signature` over `{X-Webhook-ID}.{X-Webhook-Timestamp}.{raw body}`. An unknown number and a wrong signature get the same `401` body, so nobody can learn which numbers are served here.
3. Decide with [`src/policy.ts`](../src/policy.ts): a suspended tenant takes nothing, a caller or dialed number outside `allowed_countries` is declined, then the concurrency limit decides. The country check runs first, so a call from a country the tenant does not serve is never reported as "busy".
4. Answer `connectToNumber` or `connectToUser` for an allowed call, or `reject` with `busy` or `declined`.

The decision and the count that led to it are one unit of work. `admitCall` in the store takes a per tenant lock, counts the tenant's live calls, decides, and writes the call row in one transaction. Twelve questions that arrive at the same moment with a limit of three admit exactly three, and the test suite runs that race.

Sent asks once and retries once with the same `callId`. A retry gets the stored decision and is not counted as a second call.

## Webhooks keep the live count true

The callback decides when a call starts. Only the webhooks say when it ends. [`src/webhook.ts`](../src/webhook.ts) receives the `call` events of every tenant at one address, because the organization's webhook is registered with `is_inheritable: true` and `event_types: ["call"]`.

For each delivery the handler:

1. Verifies the Standard Webhooks signature (`webhook-id`, `webhook-timestamp`, `webhook-signature`) against every secret in `SENT_DM_WEBHOOK_SECRET`. Version 1 headers are accepted too, and their event id is derived from the signed fields.
2. Maps `payload.account_id` to a tenant. An event for a profile no tenant owns is kept in a bounded table and answered `200`.
3. Checks that `payload.number` is the tenant's own number. An event that names one tenant's profile and another tenant's number is applied to neither.
4. Calls `applyCallEvent`, which records the event id and applies the event in one transaction. A second delivery of the same event id changes nothing.

A call only moves forward: `initiated`, then `answered`, then one final state, `completed`, `failed` or `rejected`. Events can arrive in any order, so an earlier state never replaces a later one, and the first final state stays. Duration and price from a late `call.completed` still fill in.

A call whose end event never arrives would hold a concurrency slot forever, so a call stops counting when it has ended or has gone stale, and never because it looks quiet. A call counts from the moment the callback admits it until its end event arrives, until Sent's record shows it ended, or until nothing has been heard from it for the tenant's `max_call_seconds` plus five minutes. When a question would be turned away at the limit, the callback first reads the tenant's recent calls from `GET /v3/voice/calls` (one request, 800 milliseconds at most), settles the calls Sent shows as ended and decides again under the same lock. `Reconcile calls` in the console does the same read on demand. [Features](features.md#which-calls-count-as-live) has the full rule.

The callback times itself. From the moment a question arrives to the moment the decision is made, including the read of Sent's calls when the question is at the limit, it measures real elapsed time and stores the milliseconds with the call (`recordDecisionMs`, the `decision_ms` column, added to an older database when it is opened). The tenant page shows it as `decided in 412 ms` on every call this app decided. Nothing else is stored or logged about it. Read against real Sent, it is the number to compare with Sent's 2.5 second wait: a decision that is far under 1.5 seconds leaves room, and one near it does not.

## The data model

| Table | What it holds |
| --- | --- |
| `tenants` | Name, status, billing, routing, profile id, agent id, number, sealed callback secret, limits, suspended flag |
| `calls` | One row per Sent call id: tenant, direction, mode, the other party's country and masked number, status, the decision, its reason and how long the decision took (`decision_ms`), failure reason, duration, price |
| `seen_events` | Event ids already applied, kept 30 days |
| `unattributed_events` | The last 500 signed events that no tenant owns, for the operator to read |

The same SQL runs on SQLite and on Postgres through one `SqlStore` ([`src/sql-store.ts`](../src/sql-store.ts)). Each backend supplies a connection, a transaction and a per key lock. SQLite runs one transaction at a time, and Postgres takes `pg_advisory_xact_lock` on the tenant.

Callback secrets are encrypted with AES-256-GCM before they are stored, with a key derived from `SECRETS_KEY`. The tenant id and the number are the authenticated context, so a sealed secret copied to another tenant's row does not open.

## Where each rule lives

| Rule | File |
| --- | --- |
| Which Sent endpoints and field names the app uses | `src/sent.ts` |
| Signature check, replay window, rotation with several secrets | `src/signature.ts` |
| Country and concurrency decision, hidden callers, stale window | `src/policy.ts` |
| Callback handler and answers | `src/callback.ts` |
| Webhook handler, attribution, event parsing | `src/webhook.ts`, `src/call-events.ts` |
| Atomic admission, idempotent events, usage | `src/sql-store.ts` |
| Tenant lifecycle: create, retry, limits, suspend, delete | `src/tenants.ts` |
| Status and checks shown in the console | `src/views.ts` |
| HTTP API, sign in, CSRF checks | `src/api.ts`, `src/http.ts`, `src/sessions.ts` |

Next: [features](features.md), [security](security.md), [limitations](limitations.md).
