# Can I use this starter to run white label voice agents for my clients?

Partly. It gives each client its own phone number, voice agent (or your own call handling code), concurrent call limit and country list, and it keeps their calls apart. It does not give your clients a branded login, a billing portal or a hosted agent runtime, so a white label product still needs those three things built on top. The only branding in the code is the platform name in the operator console, which you set with `PLATFORM_NAME`.

## Seven things agencies check

A guide from Zian AI, "White-Label AI Voice Agent Platforms: 7 Checks" (published 2026-09-26, read on 2026-12-21), lists seven things to check before you resell a voice platform. The table gives this starter's answer to each. It describes what the code in this repository does, not what any vendor's platform does.

| Check | This starter |
| --- | --- |
| A branded client login | No. There is one operator console with one shared operator password and no client users ([limitations](limitations.md)) |
| Tenant isolation | Yes, in four layers: a profile scoped Sent client, a callback secret per number, attribution by profile and number, and store queries scoped by tenant ([security](security.md#tenant-isolation)) |
| A provisioning API | Yes. `POST /api/operator/tenants` creates the sender profile, the agent and the number in three resumable steps ([HTTP API](../README.md#http-api)) |
| Client billing | No invoicing or rebilling. A tenant is created with `billing.inherit` set so that your organization pays ([the first request](how-do-i-give-each-customer-their-own-voice-agent-and-number.md#the-three-requests)), and the tenant page shows the price Sent reported for each call ([features](features.md#watch-calls)) |
| Concurrency per client | Yes. `max_concurrent_calls` per tenant, enforced by Sent on the agent and by this app in its callback ([How do I limit concurrent calls per customer?](how-do-i-limit-concurrent-calls-per-customer.md)) |
| Phone number ownership | Each number sits under the client's own sender profile, in your Sent organization. What happens to a number after its profile is deleted was not observed ([limitations](limitations.md)) |
| Exit terms | The code is MIT licensed, so you can run and change it. Sent's own terms for numbers and data were not assessed here |

## What you would build on top

- A client login and a page per client for calls and limits. The JSON API already returns them, behind the operator password.
- Your name and logo. `PLATFORM_NAME` changes the name in the pages. Colors, logo and domain are yours to change in `components/` and `app/`.
- Client billing, from the call prices the app stores.
- The voice agent. The [ai-voice-receptionist](https://github.com/sentdm-examples/ai-voice-receptionist) example is one program that answers a Sent number.

## If you mean reselling Vapi or Retell

This repository does not wrap either. [compare](compare.md) lists what Twilio, Vapi, Retell, Telnyx and Sent document for a number, a concurrency limit and a country list per customer, with sources and dates. A repository in the `VapiAI` organization on GitHub, `VapiAI/vapi-concurrency-gateway`, describes itself as per tenant concurrent call caps for anyone reselling Vapi (read on 2026-12-21).
