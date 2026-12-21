# FAQ

Questions in the words developers type. The README answers the first six. [Limitations](limitations.md) lists what the app leaves out.

## Sent voice and tenants

**Can I give each customer their own phone number and voice agent with Sent?**

Yes. A sender profile per customer, a voice agent under that profile and a number bound to the agent with `agent_id`. Every request after the profile is made with your organization key and the customer's `x-profile-id`. [How do I give each customer their own voice agent and phone number?](how-do-i-give-each-customer-their-own-voice-agent-and-number.md) has the three requests.

**What is `x-profile-id` for voice?**

A header that makes an organization key act for one of your sender profiles. Sent's OpenAPI document lists it on every voice route: agents, voice numbers, calls, tokens and participants. Only an organization key may send it, and a profile outside your organization answers `404`. In this app a `ProfileApi` sets it on every request, so tenant code cannot forget it.

**Does `max_concurrent_calls` apply per agent or per account?**

Per agent. A call over the agent's limit fails with `agent_busy`. Separately, the whole Sent account has a concurrent call cap, 50 by default, across all agents and in app calls, and a call over that fails with `concurrent_call_limit`. See [How do I limit concurrent calls per customer?](how-do-i-limit-concurrent-calls-per-customer.md).

**Does `allowed_countries` check the caller or the number dialed?**

Sent's docs call it "the countries the agent may call" and do not say whether an inbound caller is matched. This app's callback checks the caller on an inbound call and the dialed number on a call the tenant's app places, and it says so in the console and the docs. Test real Sent on a number you control. See [How do I restrict calling countries per tenant?](how-do-i-restrict-calling-countries-per-tenant.md).

**Why does each tenant get its own agent?**

Because `max_concurrent_calls` and `allowed_countries` live on the agent. One shared agent would share the limits. Sent caps the agents of one sender profile, 20 when checked on 2026-12-15, not the agents of the whole account, so a platform that gives each tenant its own profile is not bounded by it. The error is `BUSINESS_031`, and the app turns it into a sentence that names the fix.

**What happens to a caller who is turned away?**

At the agent's limit, Sent ends the call as `FAILED` with `agent_busy`. It does not offer the call to the agent and does not send it to the fallback number. In this app's callback, a call over the limit gets `reject` with `busy` and a call from a country outside the list gets `reject` with `declined`. Sent ends both as `FAILED` with `rejected`.

**Can a tenant have more than one number?**

Not in this app. One tenant has one number. The data model is one number per tenant row, and the callback finds the tenant by the number in the question.

## Setup

**Do I need a public URL?**

Yes, for the callback and the webhook. Sent only calls addresses on a public host, so a laptop needs a tunnel. `PUBLIC_BASE_URL` is the address Sent is told to post to. Without it a tenant cannot be created. `http://localhost` is accepted only so that the offline demo works.

**How do I test without a Sent account, or without calling anyone?**

Run `npm run demo`. It needs no account and no key, places no call and sends nothing to Sent. For a real account, `SENT_SANDBOX=true` makes Sent validate the profile request and create nothing, and this app simulates agents and numbers for sandbox profiles locally. Sent's `POST /v3/channels/voice/{number}/test` sends your callback a signed test question without placing a call, and the console has a button for it.

**Voice calls need to be enabled. How?**

The two copies of the docs read for this repository disagree. An older saved copy of the voice guide says to contact support@sent.dm. The live concept page says calls are available on every account with nothing to request. Ask Sent, or try a sandbox request, before you plan around either.

**Which database does it use?**

SQLite by default, in `data/platform.db`, and Postgres when `DATABASE_URL` is set. Both run the same tests. Postgres is required on Vercel, and for more than one instance.

## Webhooks and callbacks

**How do I verify a Sent voice callback signature in Node?**

Compute HMAC-SHA256 over `{X-Webhook-ID}.{X-Webhook-Timestamp}.{raw body}` with the base64 decoded part of the number's `callback_secret` after `whsec_`, and compare it with each `v1,` value in `X-Webhook-Signature` in constant time. Reject a timestamp more than five minutes from your clock. Hash the raw bytes, not re-serialized JSON. [`src/signature.ts`](../src/signature.ts) is about 40 lines, and the test file includes a known vector from the Standard Webhooks specification. Each voice number has its own secret, so pick it by the `number` in the question.

**Why is the callback secret per number and the webhook secret shared?**

Sent signs each question with the secret of the number that owns the call. The organization's inheritable webhook delivers the events of every profile signed with one secret. The app therefore keeps a sealed secret for each tenant and one webhook secret in the environment.

**How do I handle duplicate call webhooks?**

Deduplicate on the `webhook-id` header, which is identical on every attempt at an event, and group a call's events by `payload.call_id`. The app inserts the event id and applies the event in one transaction, and it never moves a call backwards. A test delivers the same event three times and checks that the price is counted once.

**What if the webhooks arrive out of order or one is lost?**

Order is not guaranteed. The app applies an earlier state after a later one without going backwards, so a `call.completed` that arrives before `call.answered` still ends in `completed`. A call whose end event never arrives keeps counting until Sent's record shows it ended, which the app reads when a question would be turned away at the limit and when you press `Reconcile calls`, or until it has gone stale after `max_call_seconds` plus five minutes.

**Why does the callback answer so fast, and what if my database is slow?**

Sent allows 2.5 seconds per attempt, including DNS and connecting, and retries once. The handler reads only the database and makes no network call. If the database is slower than that, the call fails as `callback_timeout`. Keep the database close to the app.

**Does the webhook return an error when it cannot read an event?**

No. A signed event it cannot use, or does not need, gets `200`. An error status makes Sent retry and, when deliveries keep failing, can turn the webhook off. Only a failure to store an event answers `500`, so that Sent delivers it again.

## Before you choose a platform

**How do I build a multi-tenant voice agent platform where every customer has its own phone number?**

Give each customer a unit on the platform (on Sent, a sender profile), create a voice agent under it, and bind a phone number to that agent. Keep the customer id next to the number in your own database so a call or webhook can be attributed. This starter does it in three resumable steps: profile, agent, number. See [How do I give each customer their own voice agent and phone number?](how-do-i-give-each-customer-their-own-voice-agent-and-number.md).

**How do I limit how many calls one customer can have at the same time?**

Set the limit per customer, and make sure the sum of all customer limits does not exceed your account's ceiling, or one busy customer can use another's slots. On Sent the limit is `limits.max_concurrent_calls` on the customer's agent, and the account has its own cap (50 by default). Retell applies concurrency per workspace. Vapi measures it for the whole subscription. See [How do I limit concurrent calls per customer?](how-do-i-limit-concurrent-calls-per-customer.md) and [compare](compare.md).

**How do I stop one customer from calling or receiving calls from certain countries?**

Keep a country list per customer and check it on every call. On Sent, `limits.allowed_countries` is on the customer's agent, and this starter applies the same list in its callback for calls it answers. Twilio lets a subaccount inherit dialing permissions from the main project or set its own. See [How do I restrict calling countries per tenant?](how-do-i-restrict-calling-countries-per-tenant.md).

**Is this a white label voice agent platform?**

Not by itself. It is an example of the back end: customers, numbers, limits, callback and webhooks, with an operator console. It has no branded customer portal and no voice agent runtime. [Can I use this starter to run white label voice agents for my clients?](can-i-use-this-starter-to-run-white-label-voice-agents-for-clients.md) answers seven checks agencies make, one by one. See also [limitations](limitations.md).

**How much does it cost to run?**

The hosting is about 13 US dollars a month on Render, at Render's prices of 2026-12-16. Sent's number price is not stated on any page read for this repository, and the minutes depend on your customers. See [How much does it cost to run a multi-tenant voice platform?](how-much-does-it-cost-to-run-a-multi-tenant-voice-platform.md)

**Can I cap minutes or spend per customer?**

Not in this app. It caps concurrent calls, countries and the length of one agent call, and it shows 30 days of usage per customer. [How do I cap minutes or spend per customer?](how-do-i-cap-minutes-or-spend-per-customer.md) says what to add.

**How are one customer's calls kept apart from another's?**

By a Sent client fixed to one profile, a callback secret per number, attribution by profile and number, and queries scoped by tenant. See [How do I keep one customer's calls and numbers apart from another's?](how-do-i-keep-one-customers-calls-and-numbers-apart-from-anothers.md)

**Can I use it for an AI receptionist per business?**

It creates the voice agent record and binds the number for each business. The program that talks to the caller connects to Sent as described in [Connect a voice agent](https://docs.sent.dm/start/guides/voice-agent-connect). The [ai-voice-receptionist](https://github.com/sentdm-examples/ai-voice-receptionist) example is one.

**Does it run on Vercel?**

Yes, with a Postgres database. It was deployed to a Vercel project on 2026-12-16 and a callback test was run against that deployment. See [Going live](going-live.md#vercel).

**How do I verify a signed voice callback in Node, and how do I handle duplicate call webhooks?**

See [How do I verify a signed voice callback in Node?](how-do-i-verify-a-signed-voice-callback-in-node.md) and [How do I handle duplicate call webhooks?](how-do-i-handle-duplicate-call-webhooks.md).

## What it is and is not

**Is this a Twilio or Vapi alternative?**

It is an example of a multi-tenant platform on Sent's voice API. [Compare](compare.md) lists what Sent, Twilio subaccounts, Vapi, Retell and Telnyx document for per customer limits, with dates and sources. It contains no agent runtime and no tenant portal.

**Does it include the voice agent itself?**

No. It creates the agent record and binds the number. The program that talks to the caller connects to Sent as described in [Connect a voice agent](https://docs.sent.dm/start/guides/voice-agent-connect). The ai-voice-receptionist example in this organization is one.

**Does it store transcripts or recordings?**

No. The agent's `transcripts.store` stays at Sent's default of `false`, the app never reads a recording, and the caller's number is stored with its middle starred.

**Can a tenant sign in and see its own calls?**

Not in this app. There is an operator console and a JSON API, no tenant users. [Limitations](limitations.md) says what adding one would take. Tenant isolation here is about data and credentials: separate profiles, separate secrets, and queries scoped by tenant.

**What should I test by hand before I trust this repo?**

The [manual test plan](manual-test-plan.md) has a ten minute offline smoke test, the live test with a real Sent account, and the checks that only a person can make: hearing the audio between two tabs, a call from a handset, a call from another country, and a deploy from each button. It also lists what a number and a call cost.
