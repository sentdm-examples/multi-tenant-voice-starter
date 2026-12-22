# How do I keep one customer's calls and numbers apart from another's?

Give every customer its own unit at the platform and its own secret, attribute every call and webhook to one customer by the number it names, and scope every database read by the customer id. This starter does that in four layers: a Sent client fixed to one sender profile, a callback secret per number, attribution by profile and number, and store queries that take the tenant id. A test file, `tests/isolation.test.ts`, runs the cases below.

## The four layers

| Layer | What it does | Where |
| --- | --- | --- |
| A client fixed to one customer | Every voice request for a tenant goes through a `ProfileApi` whose profile id is set when it is created and sent as `x-profile-id`. The organization key stays on the server | `src/sent.ts` |
| A secret per number | The callback finds the tenant by the number in the question and verifies the question with that number's secret. A question for tenant B signed with tenant A's secret is refused | `src/callback.ts`, `src/signature.ts` |
| Attribution by profile and number | The webhook maps `payload.account_id` to a tenant and requires `payload.number` to be that tenant's number. An event that names one tenant's profile and another tenant's number is applied to neither and is kept in the unattributed list | `src/webhook.ts` |
| Queries that take the tenant id | A list or a lookup of calls for one tenant cannot return another tenant's row. A call id belongs to one tenant, and a question or event that names another tenant's call id is refused or dropped, never merged | `src/sql-store.ts` |

The callback secret of each number is also sealed with AES-256-GCM, with the tenant id and the number as authenticated context, so a sealed value copied to another tenant's row or another number does not open ([security](security.md#tenant-isolation)).

## What is not isolated

There is no tenant login. Isolation here is about data and credentials, and one shared operator password sees every tenant. If your customers must see their own calls, you add tenant users and scope the JSON routes by their tenant id, which the store already supports. Per process rate limits, a Content Security Policy and an audit trail are not covered ([security](security.md)).

## How the operator sees it

The operator console lists every tenant with its live calls against its limit, its allowed countries and 30 days of usage, and each tenant page lists that tenant's last 25 calls with the reason for any that did not connect ([features](features.md#watch-calls)). The screenshots are in the [README](../README.md#screenshots).

Related: [How do I give each customer their own voice agent and phone number?](how-do-i-give-each-customer-their-own-voice-agent-and-number.md) and [architecture](architecture.md).
