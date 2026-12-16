# Multi-tenant voice: per customer controls on Sent, Twilio subaccounts and Vapi

This page is written by the people who maintain this Sent example, so read it with that in mind. It compares one narrow thing: what each platform documents for giving every customer of yours its own number, its own concurrency limit and its own country list. Statements about Twilio and Vapi come from pages read on 2026-12-15. If one is out of date, open an issue.

| | Sent | Twilio | Vapi |
| --- | --- | --- | --- |
| A unit per customer | Sender profile, reached with `x-profile-id` on an organization key | Subaccount | Organization |
| Own phone number per customer | Yes. A profile holds its own voice numbers, and its numbers are separate from the organization's | Yes. Twilio's page says a subaccount can have its own phone numbers and caller IDs | Not checked |
| Per customer concurrent call limit | `limits.max_concurrent_calls` on the customer's agent, `agent_busy` over it | Not checked | The concurrency page describes a limit at the subscription level, shared by all organizations in it. It does not describe a per customer cap |
| Per customer country list | `limits.allowed_countries` on the agent | Voice dialing permissions per subaccount, with inheritance from the main project that can be switched off | Not checked |
| Account wide ceiling | Concurrent call cap, 50 by default, and a cap of 20 voice agents per sender profile | Not checked | Subscription concurrency, 10 included lines on legacy accounts per organization |
| Sources | [Voice agents](https://docs.sent.dm/start/guides/voice-agents), [Error catalog](https://docs.sent.dm/reference/api/error-catalog) | [Subaccounts](https://www.twilio.com/docs/iam/api/subaccounts), [Dialing permissions](https://www.twilio.com/docs/voice/api/dialing-permissions-resources) | [Call concurrency](https://docs.vapi.ai/calls/call-concurrency) |

Where the table says "not checked", the pages read for this comparison did not settle it. That is not a claim that the feature is missing.

## What the Twilio and Vapi pages say, in their words

Twilio's subaccount page says that if you run a hosted service you can create a subaccount for each customer, and that a subaccount can have its own phone numbers and caller IDs, applications and SIP domains, and that you can manage a subaccount's calls without affecting other subaccounts. Twilio's dialing permissions page says that partners who build on subaccounts can let a subaccount inherit the main project's dialing permissions, or turn inheritance off and customize them for that subaccount. It describes outbound calls.

Vapi's concurrency page says concurrency is measured at the subscription level and that all organizations in a subscription share it, and that on legacy accounts each organization has its own subscription and its own limit of 10 included concurrent call lines.

## Pick this example when

- You already use Sent for messaging and want one sender profile per customer to cover calls too. Sender profiles are the same tenant unit that [multi-tenant-messaging-starter](https://github.com/sentdm-examples/multi-tenant-messaging-starter) uses for texts.
- You want per customer limits held on the customer's own agent record, set by an API call, with the callback code and the tests in one TypeScript repository to read.
- You want to see the whole path: onboarding, the signed callback, the signed webhooks, the live count.

## Pick something else when

- You need an agent runtime. This repository creates the agent record and binds the number. It does not contain the program that talks to the caller. The [ai-voice-receptionist](https://github.com/sentdm-examples/ai-voice-receptionist) example does.
- You want a hosted dashboard for your customers. This example has an operator console and no tenant portal.
- You already run on Twilio or Vapi and the controls above are enough for you. Moving would cost more than it returns.
- You need a limit this example does not have, such as per tenant spend caps or a per tenant call rate.

See [features](features.md#limits) for what the limits do here and [limitations](limitations.md) for what this example leaves out.
