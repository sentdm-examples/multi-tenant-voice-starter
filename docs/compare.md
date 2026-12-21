# Twilio subaccounts, Vapi, Retell, Telnyx or Sent in 2026: which gives each customer its own number and call limits?

Short answer, from the pages read: Sent and Retell document a concurrent call limit that belongs to one customer's unit (a Sent voice agent, a Retell workspace). Telnyx documents one on an outbound voice profile, for outbound calls. Vapi describes concurrency as measured for the whole subscription and shared by every organization in it. For a country list per customer, Sent, Twilio, Telnyx and Retell each document one. The table has the detail and the sources.

This page is written by the people who maintain this Sent example, so read it with that in mind. It compares one narrow thing: what each platform documents for giving every customer of yours its own number, its own concurrency limit and its own country list. Statements about Twilio, Vapi, Retell and Telnyx come from the pages linked in the last row, read on 2026-12-16. On 2026-12-17 the Twilio subaccounts and dialing permissions pages, the Vapi and Retell concurrency pages and the Telnyx concurrent call limits page were read again and said the same. On 2026-12-21 the Vapi concurrency page, the Retell concurrency and purchase a number pages and the Retell fraud protection page were read, and the Retell country cell below comes from the last one. If one is out of date, open an issue.

| Topic | Sent | Twilio | Vapi | Retell | Telnyx |
| --- | --- | --- | --- | --- | --- |
| A unit per customer | Sender profile, reached with `x-profile-id` on an organization key | Subaccount | Organization | Workspace | Managed account (the docs list a Managed accounts API to create and read them) |
| Own phone number per customer | Yes. A profile holds its own voice numbers, and its numbers are separate from the organization's | Yes. Twilio's page says a subaccount can have its own phone numbers and caller IDs | Not checked | Retell-managed US and Canada numbers can be bought in the dashboard or through the API, and the page says to add a payment method to the workspace before buying one. Whether a number can move between workspaces was not checked | Not checked |
| Per customer concurrent call limit | `limits.max_concurrent_calls` on the customer's agent, `agent_busy` over it | The page read describes a calls per second rate per account, 1 by default, and no per subaccount cap on concurrent calls. Not checked beyond that | The concurrency page describes a limit at the subscription level, shared by all organizations in it. It does not describe a per customer cap | Concurrency limits apply per workspace, each with its own quota. Pay-as-you-go workspaces get 20 by default | An outbound voice profile has `concurrent_call_limit`, which must be no more than the account's global limit. It limits outbound calls |
| Per customer country list | `limits.allowed_countries` on the agent | Voice dialing permissions per subaccount, with inheritance from the main project that can be switched off | Not checked | Allowed inbound countries are set on each phone number in the dashboard, and the page also describes limiting the countries a number can call | `whitelisted_destinations` on an outbound voice profile |
| Account wide ceiling | Concurrent call cap, 50 by default, and a cap of 20 voice agents per sender profile | Up to 1000 subaccounts per main account by default | Subscription concurrency, 10 included lines on legacy accounts per organization | Per workspace quota, adjustable in the dashboard | A concurrent call limit for the account: 2 for a new account and 10 after level 2 verification, higher on request |
| Sources | [Voice agents](https://docs.sent.dm/start/guides/voice-agents), [Error catalog](https://docs.sent.dm/reference/api/error-catalog) | [Subaccounts](https://www.twilio.com/docs/iam/api/subaccounts), [Dialing permissions](https://www.twilio.com/docs/voice/api/dialing-permissions-resources), [CPS](https://www.twilio.com/docs/glossary/cps) | [Call concurrency](https://docs.vapi.ai/calls/call-concurrency) | [Concurrency](https://docs.retellai.com/deploy/concurrency), [Purchase a number](https://docs.retellai.com/deploy/purchase-number), [Fraud protection](https://docs.retellai.com/reliability/fraud-protection) | [Concurrent call limits](https://developers.telnyx.com/docs/voice/sip-trunking/configuration/concurrent-limits), [Create an outbound voice profile](https://developers.telnyx.com/api-reference/outbound-voice-profiles/create-an-outbound-voice-profile), [Managed accounts](https://support.telnyx.com/en/articles/4951492-managed-accounts), [List managed accounts](https://developers.telnyx.com/api-reference/managed-accounts/lists-accounts-managed-by-the-current-user) |

Where the table says "not checked", the pages read for this comparison did not settle it. That is not a claim that the feature is missing. The Twilio help article on simultaneous calls needs JavaScript to display and could not be read for this page, so Twilio's concurrency is left unchecked on purpose.

## What the pages say, in their words

Twilio's subaccount page says that using a subaccount you can segment each of your customers' use of Twilio and keep it separate from all the rest, that a main account can only have up to 1000 subaccounts by default, and that Twilio bills all subaccount usage to the main account. Twilio's dialing permissions page says that partners who build on subaccounts can let a subaccount inherit the main project's dialing permissions, or turn inheritance off and customize them for that subaccount. It describes outbound calls.

Vapi's concurrency page says concurrency is measured at the subscription level and that all organizations in a subscription share it, and that on legacy accounts each organization has its own subscription and its own limit of 10 included concurrent call lines.

A repository in the `VapiAI` organization on GitHub, `VapiAI/vapi-concurrency-gateway`, describes itself as "Per-tenant concurrent call caps for anyone reselling Vapi" and says that when you resell Vapi you buy concurrency as a pool that your clients share on a first come basis (read on 2026-12-21, 0 stars, last push 2026-10-17). It is a service that sits in front of Vapi, so on Vapi a per customer cap is something you add. Whether Vapi maintains that repository as a supported product was not checked.

Retell's concurrency page says concurrency limits apply per workspace, not per account, that each workspace has its own quota, burst settings and reserved inbound capacity, and that traffic in one workspace does not consume slots in another.

Telnyx's concurrent call limits page says the limit controls the maximum number of simultaneous outbound calls allowed on an account and applies globally across all outbound voice profiles. The create outbound voice profile reference lists `concurrent_call_limit` (no more than your global limit, null for no limit) and `whitelisted_destinations` (a list of country codes) as fields of a profile.

## Pick this example when

- You already use Sent for messaging and want one sender profile per customer to cover calls too. Sender profiles are the same tenant unit that [multi-tenant-messaging-starter](https://github.com/sentdm-examples/multi-tenant-messaging-starter) uses for texts.
- You want per customer limits held on the customer's own agent record, set by an API call, with the callback code and the tests in one TypeScript repository to read.
- You want to see the whole path: onboarding, the signed callback, the signed webhooks, the live count.

## Pick something else when

- You need an agent runtime. This repository creates the agent record and binds the number. It does not contain the program that talks to the caller. The [ai-voice-receptionist](https://github.com/sentdm-examples/ai-voice-receptionist) example does.
- You want a hosted dashboard for your customers. This example has an operator console and no tenant portal.
- You already run on Twilio, Vapi, Retell or Telnyx and the controls above are enough for you. Moving would cost more than it returns.
- You need a limit this example does not have, such as per tenant spend caps or a per tenant call rate.

See [features](features.md#limits) for what the limits do here and [limitations](limitations.md) for what this example leaves out.
