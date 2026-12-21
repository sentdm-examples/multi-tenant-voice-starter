# Multi-tenant Voice Starter at a glance

A short fact sheet for people and coding agents that need the main facts without reading the README. Every line is covered in the README or a guide linked from it.

## What it is

An open source example of a multi-tenant voice platform on [Sent](https://sent.dm), in TypeScript and Next.js 16. Each customer of yours (a tenant) gets its own Sent sender profile, its own voice agent or your own callback code, its own phone number and its own call limits. MIT license. Node.js 22.13 or later.

## What each tenant has

| Part | Detail |
| --- | --- |
| Unit at Sent | One sender profile, reached with the `x-profile-id` header on an organization key |
| Number | One voice number under the profile, bound to the agent with `agent_id` |
| Routing | A Sent voice agent, or a callback (this app answers each call and rings the tenant's desk number) |
| Limits | `max_concurrent_calls`, `allowed_countries` and `max_call_seconds`. Defaults for a new tenant: 5 calls, `US`, 3600 seconds |
| Account ceiling | Sent's concurrent call cap, 50 by default, shared by every tenant. The console warns when tenant limits add up to more |

## What it does

- Answers Sent's signed `call.request` question for each call with `connectToNumber` or `reject`, deciding in this order: suspended, country, concurrency.
- Verifies callbacks and `call.*` webhooks over the raw bytes, with a constant time comparison and a five minute replay window.
- Applies each webhook event once, so a duplicate delivery changes nothing, and never moves a call backwards.
- Gives an operator console and a JSON API to create, suspend, resume and delete tenants and to see live calls, calls turned away and 30 day usage.
- Places browser calls as a tenant's number with `@sentdm/voice-client`.
- Runs offline with `npm run demo`, on SQLite or Postgres, in Docker, on Render and on Vercel.

## What it does not do

- It has no voice agent runtime. The program that talks to the caller is yours ([ai-voice-receptionist](https://github.com/sentdm-examples/ai-voice-receptionist) is one).
- It has no tenant login, no per customer spend limit and no call rate limit.
- It supports one number per tenant.

## Where to read more

- [README](../README.md) for the demo, the real setup, the deploy buttons and the HTTP API.
- [How do I give each customer their own voice agent and phone number?](how-do-i-give-each-customer-their-own-voice-agent-and-number.md)
- [How do I limit concurrent calls per customer?](how-do-i-limit-concurrent-calls-per-customer.md)
- [How do I restrict calling countries per tenant?](how-do-i-restrict-calling-countries-per-tenant.md)
- [compare](compare.md) for Sent, Twilio subaccounts, Vapi, Retell and Telnyx.
- [limitations](limitations.md) and [testing record](testing-record.md) for what was and was not run against real Sent.
