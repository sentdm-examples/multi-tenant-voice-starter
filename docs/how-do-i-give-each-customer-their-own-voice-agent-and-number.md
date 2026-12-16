# How do I give each customer their own voice agent and phone number?

Create a Sent sender profile for the customer, create a voice agent under that profile, and turn calls on for a number under the same profile with `agent_id` set. Three requests, all made with your organization key, the last two with the customer's `x-profile-id`.

## The three requests

```bash
# 1. The customer's sender profile. The organization pays when billing.inherit is true.
curl -X POST "https://api.sent.dm/v3/sender-profiles" \
  -H "x-api-key: $SENT_API_KEY" -H "Idempotency-Key: tenant-42-profile" -H "Content-Type: application/json" \
  -d '{ "name": "Maple Street Dental", "short_name": "Maple Dental", "billing": { "inherit": true } }'

# 2. The customer's agent, owned by that profile.
curl -X POST "https://api.sent.dm/v3/voice/agents" \
  -H "x-api-key: $SENT_API_KEY" -H "x-profile-id: $PROFILE_ID" -H "Idempotency-Key: tenant-42-agent" -H "Content-Type: application/json" \
  -d '{ "name": "Maple Street Dental", "session_type": "text", "limits": { "max_concurrent_calls": 2, "allowed_countries": ["US"] } }'

# 3. The customer's number, bound to the agent. Leave number out to be given a new US number.
curl -X POST "https://api.sent.dm/v3/channels/voice" \
  -H "x-api-key: $SENT_API_KEY" -H "x-profile-id: $PROFILE_ID" -H "Idempotency-Key: tenant-42-number" -H "Content-Type: application/json" \
  -d '{ "area_code": "212", "callback_url": "https://voice.example.com/voice/callback", "agent_id": "'$AGENT_ID'" }'
```

The third answer carries `callback_secret`, which Sent shows once, when calls are turned on and when the secret is rotated. Store it. This starter seals it with AES-256-GCM and never returns it from the API.

## Why one agent per customer

The limits live on the agent. A shared agent would share `max_concurrent_calls` and `allowed_countries` between customers, so a per customer limit needs a per customer agent. Sent caps the agents a sender profile may hold. On 2026-12-15 one profile took 20 agents and the 21st was refused with `BUSINESS_031` ("This account may hold at most 20 voice agents."), while the organization and its other profiles held more than 20 between them. So the cap does not limit how many tenants the platform can have: each tenant is its own profile with its own one agent. If the cap is ever reached, the starter marks the tenant failed and says why.

## Binding takes time

`agent_id` on the number makes the agent win over `callback_url` for calls to that number. The carrier applies the move on its own clock. The answer to the bind often reads `routes_to: "agent_pending"`, and calls follow within about an hour. The console shows the tenant as `Provisioning` until a read says `agent`, and `Refresh from Sent` makes that read. Bind a number before you need it.

## Why the callback URL is set as well

Calls to a number bound to an agent go to the agent. Calls your own app places from the number, with a voice token bound to it, still go through the callback. Setting both keeps one number serving both, and it lets this app hold the same limits on the calls it answers.

## Where the code is

- [`src/sent.ts`](../src/sent.ts): `createProfile`, `createAgent`, `addVoiceNumber`. Tests in `tests/sent.test.ts` pin the field names and `x-profile-id` on every call.
- [`src/tenants.ts`](../src/tenants.ts): the three steps with an idempotency key per step, and retry from the failing step.

## What was checked against real Sent

Requests 1 and 2 were run against real Sent on 2026-12-15 and behaved as written, with two differences from what this page said before: `short_name` is required on the profile (3 to 11 characters of letters, digits and spaces, at least one letter; a missing one is a `400`), and the agent answers `201` with its own `signing_secret` even when it has no `websocket_url`. The agent is visible only with the profile's `x-profile-id`: the organization's own agent list does not show it, and another profile's id answers `404`.

Request 3 was not completed. This account answered every request for a new number, with or without `agent_id` and in sandbox mode too, with `403 BUSINESS_034` ("The account is not ready to run agents", `billing_auto_charge`: turn on auto-charge). A request with `number` set to one of the account's own numbers answered `400 BUSINESS_022` ("Phone number is not owned by this account"): a sender profile holds only the numbers that are its own, and the organization's numbers are not. A new profile holds none. So a number comes from a request for a new one once the account is ready, or, not tried, from a number put on the profile at Sent before the tenant is retried.

Voice calls were usable on this account without a request that the checks could see: agents, the voice number list and the callback test all answered. That does not settle whether another account needs support@sent.dm first, because the voice pages disagree and this account may have been enabled earlier.

See also [architecture](architecture.md) and [going live](going-live.md).
