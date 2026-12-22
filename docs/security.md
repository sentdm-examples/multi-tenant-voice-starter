# Security

How the app keeps one tenant's calls, secrets and limits away from another's, and what it does not cover. [SECURITY.md](../SECURITY.md) says how to report a problem.

## Tenant isolation

There is no tenant login, so isolation is about data, credentials and the two endpoints Sent calls.

- Every voice request for a tenant goes through a `ProfileApi` whose profile id is fixed when it is created and is sent as `x-profile-id`. The organization key stays on the server.
- The callback finds the tenant by the number in the question and verifies the question with the secret of that number. A question for tenant B signed with tenant A's secret is refused.
- The callback secret of each number is sealed with AES-256-GCM. The tenant id and the number are authenticated context, so a sealed value copied to another tenant's row or another number does not open.
- The webhook maps `payload.account_id` to a tenant and requires `payload.number` to be that tenant's number. An event that names one tenant's profile and another tenant's number is applied to neither and is kept in the unattributed list.
- A call id belongs to one tenant. A question or an event that names another tenant's call id is refused or dropped, never merged.
- Store reads for calls take the tenant id, so a list or a lookup for one tenant cannot return another tenant's row.

Tests in `tests/isolation.test.ts` run these cases, and `tests/store.test.ts` covers the store level ones.

## Verifying what Sent sends

- Callback questions and webhooks are checked with HMAC-SHA256 over the exact bytes received, compared in constant time, with a five minute replay window. A body that was parsed and re-serialized fails.
- A wrong signature and an unknown number get the same `401` body.
- The webhook accepts the Standard Webhooks headers and the version 1 `X-Webhook` headers. A version 1 delivery without an `X-Webhook-Event-ID` header is refused, but that header is not signed, so it is not used to deduplicate: the event id is a SHA-256 over the signed id, the timestamp and the raw body, which the signature covers. Swapping the header on a captured delivery does not make it count twice.
- Several webhook secrets can be configured at once for a rotation.

## Secrets

The app reads every secret from environment variables: `SENT_DM_API_KEY`, `SENT_DM_WEBHOOK_SECRET`, `OPERATOR_PASSWORD`, `SESSION_SECRET` and `SECRETS_KEY`. Values that start with `change-me` are refused at startup.

- The callback secret of a number is stored encrypted and is returned by no API route and no page.
- The agent signing secret is shown once, in the answer to the create call, and is not stored.
- The one-time API key that Sent returns when it creates a sender profile is discarded.
- The organization key, the webhook secret and the callback secrets appear in no log line and no response. Tests check the API responses for them.
- Caller numbers are stored with the middle starred, never whole.

## The operator console

- Sessions are HMAC signed cookies (`HttpOnly`, `SameSite=Lax`, `Secure` on https, 12 hours) bound to the operator password, so a new `OPERATOR_PASSWORD` ends older sessions.
- A `POST`, `PATCH` or `DELETE` under `/api/` must be `application/json`, and when it carries an `Origin` header that host must be the request host.
- Responses carry `nosniff`, `X-Frame-Options: DENY` and a strict referrer policy, and the API sends `Cache-Control: no-store`. Request bodies are limited to 100 KB. The `Permissions-Policy` allows the microphone for this site only, for browser calling, and keeps camera and location off.
- A voice token is minted only for a signed in operator, at the server, with the organization key and the tenant's profile. The browser holds the token, which is bound to one tenant's number and lives 300 seconds, and never the key. The route is a `POST` with the same JSON and origin rules, so a page on another site cannot mint one. Whoever holds the operator password can place calls as any tenant's number, within that tenant's limits, and a call to a phone is billed to the account.

### Sign in limits

Sign in is limited to 5 failures in 5 minutes per address and overall, counted before the password is compared so that parallel guesses cannot beat it. The overall counter means a stranger can lock the operator out for five minutes. Without `TRUST_PROXY` the client address is unknown and only the overall limit applies. The limiter lives in process memory.

## What the tests cover

Signature checks (a published Standard Webhooks vector, tampering, replay, rotation), sealed secrets, country and concurrency decisions, the atomic admission race, idempotent events and out of order events, attribution, tenant isolation, the Sent wrapper's exact request fields, the API's access rules, and the offline demo. [Going live](going-live.md#what-was-checked) lists the runs.

## Dependencies

The browser SDK `@sentdm/voice-client` depends on `pubnub`, whose Node build pulls in `proxy-agent` and a vulnerable `basic-ftp`. The page runs the browser build of `pubnub` (`next.config.ts` aliases it), and the Node build never loads, so the code is not reached. `package.json` still overrides `basic-ftp` to a fixed version so that `npm audit` is clean. Drop the override when the SDK moves to a `pubnub` that does not need it.

## Not covered

Rate limits per process only, no Content Security Policy, no audit trail, no per tenant API keys, no encryption of the rest of the database, and no protection against an operator with database access, who can read the sealed secrets with the same `SECRETS_KEY` the app holds.
