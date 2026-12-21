# How do I restrict calling countries per tenant?

Set `limits.allowed_countries` on the tenant's voice agent to a list of ISO 3166-1 alpha-2 codes, and apply the same list in your callback for calls your own code answers. Leaving the field out allows every country. An empty list is refused by Sent.

Platforms handle a per customer country list differently. A Twilio subaccount can inherit the main project's dialing permissions or have its own ([dialing permissions](https://www.twilio.com/docs/voice/api/dialing-permissions-resources), read on 2026-12-17), and [compare](compare.md) lists the others. On Sent, the list lives on the customer's voice agent, as the first sentence says.

## What Sent documents

On a voice agent, `limits.allowed_countries` is "ISO 3166-1 alpha-2 codes of the countries the agent may call". Sent requires at least one code when the field is sent and counts a code listed twice once. A transfer is checked against `transfer_targets`, not against this list. Sent's docs do not say whether an inbound caller's country is also matched, so test it on a number you control before you rely on it.

## The rule this starter applies in its callback

A call question names the other party. The callback judges that party:

| Call | Party judged |
| --- | --- |
| Someone dials the tenant's number (`direction: "inbound"`) | The caller, from `from.number` |
| The tenant's app places a call (`direction: "outbound"`) | The dialed number, from `to.number` |
| A call between app users or into a conference room | Nobody, because there is no phone number to check |

The country comes from the phone number with the `libphonenumber-js` metadata, so shared prefixes are told apart by area code: `+1 416` is Canada and `+1 212` is the United States.

Two cases fail closed when a list is set, because the platform cannot show the caller is in an allowed country:

- A caller who withheld the number (`from.kind: "anonymous"`).
- A number that matches no country.

A declined call is answered with `{ "action": { "action": "reject", "reason": "declined" } }`. Sent ends it as `FAILED` with the reason `rejected`. The call row shows `country_not_allowed`, so the console can tell the app's own refusal from a person who did not pick up.

## Order matters

The callback checks, in this order: suspended, a route exists, country, then the concurrency limit. A caller from a country the tenant does not serve is declined before the count is read, so that call never looks like "busy" and never takes a slot.

## Set it per tenant

The console and `PATCH /api/operator/tenants/:id` take `allowedCountries`:

```bash
curl -X PATCH http://127.0.0.1:3000/api/operator/tenants/$TENANT_ID \
  -H "Content-Type: application/json" -H "Cookie: $OPERATOR_COOKIE" \
  -d '{ "allowedCountries": ["US", "CA"] }'
```

Send an empty list to allow every country. The app writes the list to the agent first and saves it only after Sent accepts it. The default for new tenants is `DEFAULT_ALLOWED_COUNTRIES`, which is `US` unless you change it, because a platform that opens every country by default gives toll fraud a way in.

## Examples

- To block international calls for one customer, give that customer a list with only its own country, for example `["US"]`. A call from, or dialed to, a number in any other country is declined in the callback, and so is a caller who hides the number.
- For a customer that serves the United Kingdom and Canada, send `["GB", "CA"]`. The country comes from the number, so `+1 416` counts as `CA` and `+1 212` as `US`.
- The list belongs to one tenant. A customer that needs a different list is a different tenant, with its own number and its own agent.

## Where the code is

- [`src/countries.ts`](../src/countries.ts): country of a number, list validation, number masking.
- [`src/policy.ts`](../src/policy.ts): `peerOf`, `countryAllowed` and `decide`. The tests in `tests/policy.test.ts` cover each case above.

## What was checked against real Sent

On 2026-12-15 a real agent stored `limits.allowed_countries` as sent, cleared it with `null`, and refused an empty list with `400` ("Name at least one country, or leave the field out to allow every country."). That is why the app sends `null` for "every country" and never an empty list.

The country rule in the callback has run against real Sent: on 2026-12-16 a browser call to a number outside the tenant's countries (`+442079460123` from a tenant that allows US and IN) was answered `reject` by the callback, Sent recorded the call as `FAILED` with `failure_reason` `rejected`, and the console showed the country reason ([Calling from the browser](browser-calling.md#what-was-observed)). Not run: a call coming in from a real phone in another country, Sent's own `allowed_countries` check on such a call, and what a turned away phone caller hears. The mock does not enforce an agent's `allowed_countries` either.

See also [How do I limit concurrent calls per customer?](how-do-i-limit-concurrent-calls-per-customer.md).
