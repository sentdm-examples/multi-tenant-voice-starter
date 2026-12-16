# Limitations

What this example does not do, and what it did not verify. Read it before you build on it.

## What was checked against real Sent

On 2026-12-15 the app was run against a real Sent account (an organization account used for testing) with the organization key, through a public tunnel, with `SENT_SANDBOX=true` first and then `false`. Every test resource was named `v14-e2e-` and deleted afterwards. That day the account refused every request for a new voice number, so everything that needs a tenant number could not be checked. On 2026-12-16 Auto Charge was turned on at the same account and the number steps were run (rows marked 2026-12-16 below).

Observed, and why it counts as observed:

| Check | Result |
| --- | --- |
| Sandbox mode | Sent validated the profile request and created nothing. The profile answer carried an id of a profile that does not exist, so the app now ignores it and uses a stand in id (a bug, fixed) |
| Profile create | Needs `short_name` (a bug, fixed: the app sent none and Sent answered `400`). `billing: { inherit: true }` read back as sent. Duplicate short names are accepted. Delete answers `204`, works while the profile holds an agent, and a second delete answers `404` |
| `x-profile-id` on voice requests | Agents created, read, changed and deleted under a profile. The organization's agent list does not show them, an organization agent read under a profile id answers `404`, and so does any request under a deleted profile. The profile's voice number list is empty and the organization's numbers answer `404` under it |
| Agent fields | `tools`, `transfer_targets`, `fallback`, `greeting` and `limits` read back as the app sent them. The `signing_secret` is returned on create and is `null` on a read |
| Limits | Pushed from the console and read back from Sent for all three keys. `allowed_countries: null` clears the list and an empty list is refused. A partial `limits` object resets the keys it leaves out. `max_concurrent_calls` accepts 1 to 50 (the account cap, the default of `ACCOUNT_CALL_CAP`). A change made at Sent is noticed by `Refresh from Sent` |
| Agent cap | 20 agents per sender profile. The 21st create answered `409 BUSINESS_031`, while the account held more than 20 agents across its profiles. The old claim that the account cap bounds the number of tenants was wrong |
| Webhook setup | `npm run setup:webhook` created a version 2 webhook with `call` and `is_inheritable: true`, refused a second one for the same address, and `--force` replaced it. Platform setup read it as done |
| Webhook delivery | `POST /v3/webhooks/{id}/test` delivered all six call events (`call.initiated`, `call.answered`, `call.agent_connected`, `call.completed`, `call.failed`, `call.recording_ready`) through the tunnel. The signature (`webhook-id`, `webhook-timestamp`, `webhook-signature`, `Svix-Webhooks` user agent) verified with the secret from setup, and each event was parsed. They are samples with the account id `00000000-0000-0000-0000-000000000000`, so they landed in the unattributed list, as designed |
| Number requests | 2026-12-15: `403 BUSINESS_034` for every request for a new number, with or without an agent, in sandbox mode too, with only `billing_auto_charge` listed as missing (Auto Charge off). `400 BUSINESS_022` for a number the profile does not hold, including the account's own SMS number. The app now shows Sent's reason and the fix for both (a bug, fixed: a `403` was shown as "Sent rejected the organization API key"). 2026-12-16, Auto Charge on: the same tenant request (agent routing, area code 208) succeeded and nothing else was flagged |
| Tenant with a new number | 2026-12-16: the tenant reached `ready` with a new US number, a profile and an agent. Read back at Sent with `x-profile-id`: the number `ACTIVE`, `routes_to` `agent`, the agent id of the tenant's agent, a `callback_url` set, and the agent's limits `max_call_seconds` 3600, `max_concurrent_calls` 1, `allowed_countries` `["US","IN"]` as configured. The tenant page showed all six checks done |
| Callback test on a tenant number | 2026-12-16: `Test the callback` returned `ok`. Sent's signed test question reached `/voice/callback` through the tunnel and the signature check passed with the per number secret that the app stored when it created the number |
| Webhook registered again | 2026-12-16: a fresh webhook registered with `npm run setup:webhook` over the tunnel, and the setup page showed all four items done |
| Callback test | `POST /v3/channels/voice/{number}/test` on an existing number with a dead callback URL answered `connection_failed` and still returned the exact signed question: `direction: "outbound"`, `from: { kind: "user", identity: "test-user" }`, `to` a sample number, `test: true`, `version: "1"`, headers `X-Webhook-ID` (the number's sender id), `X-Webhook-Timestamp`, `X-Webhook-Signature` as `v1,` and Base64, and the `+` written as `\u002B` in the body. A number without a callback URL answered `400`. The app reads that shape, and it answers `401` to an unsigned or wrongly signed question through the tunnel |
| Real call records | 71 call records of the account, parsed with `toCallRecord`: statuses `COMPLETED` and `FAILED`, failure reasons `callback_timeout` and `agent_unreachable`, the caller as `from.value` on an inbound call from a phone, a numeric `price` that is `null` on a failed call, and `mode` `agent` or `inapp`. A call placed from the browser SDK to the number itself shows that number as `to` and as `connected_number` |
| SDK paths | The SDK writes the `+` of a number unencoded in the path, and Sent accepts it |

On 2026-12-16 browser calling and a Vercel deployment were added and checked against the same account (headless Chromium, fake microphone and speaker):

| Check | Result |
| --- | --- |
| Voice token | `POST /v3/voice/tokens` with the tenant's `x-profile-id`, an identity `op-<tenant id>-<line>`, the tenant's number and `ttl` 300 answered `200` with `token`, `identity`, `number` and `expires_at`. The same request without the profile header answered `400 BUSINESS_024`, because the number belongs to the profile |
| Browser registration | The SDK registered with that token, on `http://localhost` through the tunnel and on `https://` on Vercel, and reported the tenant's number as the line calls go out from. Registration with notifications blocked failed with an unhelpful sentence, which the panel now explains |
| Callback question from a browser | A call to `+442079460123` from a tenant that allows US and IN reached `/voice/callback` signed, and was answered `reject`. Sent's record: `FAILED`, `failure_reason` `rejected`, `from.kind` `user`, `to.kind` `number`, `number` the tenant's. The console listed it as turned away for its country, and nothing was charged |
| Call between two browser lines | Line `A` called line `B`, `B` answered, both reported `connected` and then `completed`. Sent's record: `COMPLETED`, duration 19 s locally and 7 s on Vercel, one billed minute at 0.018 (USD in `legs[].currency`). Sent asked the callback once for the call. The `call.*` webhooks of the tenant's profile arrived, were attributed to the tenant by `payload.account_id` and moved the call to `completed` with its price. This is the first real call webhook seen, and it settles the attribution that the sample events could not |
| Concurrent call limit | With a limit of 1 and a call live between `C` and `D`, a call from `A` to `B` was answered `reject` with `busy` by this app, and the console said `Turned away at the concurrent call limit.` Sent's record is `FAILED` with `rejected`, which does not say `busy` |
| Unattended ring | One attempt in four to ring a registered tab did not reach it, and the call ended `NO_ANSWER` after about ten seconds. The other attempts were answered within two seconds |
| Vercel | A production deployment with a Neon Postgres database: sign in, platform setup (all four items done), a webhook registered by `npm run setup:webhook`, a signed test event accepted, a new tenant with a number created (about 30 seconds), `Test the callback` `ok`, browser calls, and webhooks applied across function instances. The address of one deployment answered 302 to Vercel's sign in page, so only the production address works for Sent |
| Pooled Postgres | A session scoped advisory lock leaked behind the PgBouncer of a pooled Neon address and every later start, `/healthz` included, timed out (a bug, fixed: the lock is transaction scoped) |

Not verified in that run: audio. The fake devices carry a generated tone that nobody heard. Calls to a phone, and to the tenant's own number, were not placed. The cold start of the callback function alone was not timed.

Not verified, and why:

- A real phone call into a tenant number, which is what reaches the agent, and so `agent_busy` and Sent's own `allowed_countries` on a call. Sent has no API that starts a call, so a call needs a phone. The callback decision, the concurrent call limit of this app and the tenant's call webhooks were seen on calls placed from the browser, which Sent asks the callback about. An inbound call to a callback tenant, and the `call.*` webhooks of an inbound call, were not.
- Suspend, resume, rotate secret and reconcile on a real tenant number, and what happens to a number when its profile is deleted.
- Whether another account has voice enabled without asking support@sent.dm. The test account could create agents and read and test voice numbers without any request that was visible, and it may have been enabled earlier.
- What a number costs. It is not known, and the number steps were run only on a demo account.
- A tenant that brings a number its own profile holds. The first attempt fails with `BUSINESS_022`. Retrying after the number is put on the profile was not tried.
- Audio, and calls to phones: see the browser calling checks above.
- Deploy: the Docker image was built and run on 2026-12-16 against the offline mock (arm64, Postgres and SQLite). A Vercel deployment was made and checked, as listed above. A Render deploy was never seen: `render.yaml` passes Render's schema and a test, and no Render service was created. Neither deploy button was clicked, and they only work once this code is on the default branch.

## What the app leaves out

- No tenant portal and no tenant users. One operator password for the console, no per user accounts, no two factor sign in, no audit trail.
- No voice agent runtime. The app creates the agent record, and the program that talks to the caller is yours.
- One number per tenant, and the number is a US number when the app asks Sent for a new one. A tenant can bring a number it already holds.
- One organization key for the whole app. Sent can issue a key per sender profile, and this app discards the one-time key that `POST /v3/sender-profiles` returns.
- The callback routes two shapes: an inbound call rings the desk, and a call the tenant's app places goes to what it dialed. No menus, no hold, no recording, no conference rooms.
- A tenant's `max_call_seconds` is enforced by Sent on agent calls only. A forwarded call has no length limit here, because the callback contract has none for `connectToNumber`.
- No spend limit and no call rate limit per tenant. Usage shows the price Sent reports, without a currency.
- No outbound calls placed by the platform. Sent has no API that starts a call: every call begins with a caller or an app user. The operator can place calls from the browser panel, as the tenant's number, with the [limits of that panel](browser-calling.md#limits-of-the-panel).
- The country of a caller on an agent call is only known after `Reconcile calls`, because the call webhooks do not carry the caller's number. Sent's own limit still applies to those calls.

## Operating limits

- With SQLite, run one instance. With Postgres the per tenant lock is a database lock, so the concurrency count is exact across instances, while the sign in limiter is per process.
- A callback secret is replaced the moment Sent answers a rotation. Questions that arrive before the new secret is stored are refused with `401`, which Sent treats as the app refusing the call. There is no window in which both secrets work for callback questions. The webhook secret does accept several, separated by commas.
- A callback secret cannot be recovered. If `SECRETS_KEY` is lost or changed, the sealed secrets in the database cannot be opened and every number needs `Rotate callback secret` after the key is restored.
- The tenant limits can add up to more than the Sent account's concurrent call cap. The console warns, and it does not refuse.
- Sessions cannot be revoked one by one. Sign out clears the cookie, and a copied cookie works until it expires after 12 hours or the operator password changes.
- The operator sign in lock counts failures from every address, so a stranger can lock the operator out for five minutes. See [security](security.md#sign-in-limits).

## Things that follow from Sent

- A number bound to an agent starts reaching it within about an hour. The console shows `Provisioning` until Sent reports `agent`.
- A change of limits reaches calls that start after it.
- Each tenant that has an agent uses one agent of its own sender profile, and Sent caps those at 20 per profile.
- A new number needs an account that Sent considers ready. On the test account the only thing missing was Auto Charge: with it off every request for a new number was refused with `BUSINESS_034`, and with it on the same request succeeded. The cost of a number is not known.
- A webhook that keeps failing can be turned off by Sent. Platform setup reads it and says so.
