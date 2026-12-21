# Features

What the app does, one capability at a time. For how the parts fit together read [architecture](architecture.md).

## Create a tenant

The operator console (`/operator/tenants/new`) or `POST /api/operator/tenants` creates a tenant in up to three steps. Each step saves what it got before the next starts, and every Sent request carries an idempotency key made from the tenant id and the step, so a retry never creates a second profile, agent or number.

1. A sender profile: `POST /v3/sender-profiles` with the tenant name and a `short_name` that Sent requires (3 to 11 characters of letters, digits and spaces, with a letter), which the app derives from the name: `Maple Street Dental` becomes `Maple Stree`. A voice tenant never uses it, and two profiles may share one. When the organization pays, the request carries `billing: { inherit: true }`. When the tenant pays first it carries no billing block, which is Sent's default of "the profile pays first and the organization covers what its balance cannot".
2. A voice agent, for tenants whose calls an agent answers: `POST /v3/voice/agents` with `x-profile-id`, `session_type: "text"`, the greeting, the limits, and the desk number as the only transfer target and the fallback.
3. A voice number: `POST /v3/channels/voice` with `x-profile-id`, the callback URL and the agent id. Leave the number and the area code out, or give an area code, to be given a new US number. A number the tenant holds counts only if the tenant's own sender profile holds it: the profile this app has just created holds none, and the organization's numbers do not count (`400 BUSINESS_022`).

A failed step marks the tenant `failed` with a sentence that names the cause and a fix, keeps what was already created, and shows a Retry action. The common failures have their own text. For example `BUSINESS_034` (`403`) says the Sent account is not ready to get a new number and names what is missing, such as Auto Charge, and `BUSINESS_031` says the sender profile holds as many voice agents as it may. Checked live on 2026-12-15: a tenant that fails at the number step keeps its profile and agent, a retry reuses both without creating another, and deleting it removes both from Sent. Checked live on 2026-12-16, with Auto Charge on: the same request with an area code succeeded, the tenant was `ready`, and Sent held the number, the agent and the limits as configured.

The first screen of the form has these fields:

| Field | Meaning |
| --- | --- |
| Business name | 2 to 40 characters. It names the profile and the agent |
| Who answers calls | `agent` or `callback`. See [architecture](architecture.md#two-ways-a-call-is-answered) |
| Front desk number | Required for `callback`. For `agent` it is the transfer target and the fallback |
| Agent address | Optional `wss://` address Sent connects to for each call. Empty means the agent connects in to Sent |
| Greeting | What an agent says first. A default with the business name is used when empty |
| Max concurrent calls, allowed countries, max call length | The tenant's [limits](#limits) |
| Number or area code | A number the tenant's own sender profile holds, or three digits for a new number. A new number is requested from Sent, and what it costs was not checked. Sent refused every request for a new number on the account used for the live check until Auto Charge was turned on |
| Billing | The organization pays, or the tenant pays first |

## Limits

Each tenant has three limits. They start from the defaults in `.env` and change per tenant.

| Limit | Field at Sent | What this app does with it |
| --- | --- | --- |
| Max concurrent calls | `limits.max_concurrent_calls` | Counts the tenant's live calls and turns the call over the limit away with `reject` and `busy` |
| Allowed countries | `limits.allowed_countries` | Declines a call whose other party is in another country, with `reject` and `declined` |
| Max call length | `limits.max_call_seconds` | Written to the agent, which Sent enforces. It also decides when an answered call that never ended stops counting as live |

Changing a limit writes it to the agent first. Sent's docs say a `PATCH` replaces `limits` whole and that keys left out return to their defaults, so the app always sends all three. If Sent refuses, nothing changes here, and the console never shows limits that Sent does not hold. A change reaches calls that start after it. Calls already going keep the settings they started with.

Which party is matched against `allowed_countries` is this app's own rule: for a call to the tenant's number it is the caller, and for a call the tenant's app places it is the dialed number. Sent's docs call the field "the countries the agent may call" and do not say which party Sent checks on an inbound call. A hidden caller, and a number that matches no country, fail closed when a list is set. A call between app users has no phone number on the other side and has no country to check. [How do I restrict calling countries per tenant?](how-do-i-restrict-calling-countries-per-tenant.md) has the details.

The console adds the limits of all tenants and shows the total next to the concurrent call cap of the whole Sent account, which is 50 by default. When the total is higher, one busy tenant can use slots another tenant was promised, because the account cap is shared and Sent turns the call away with `concurrent_call_limit`. [How do I limit concurrent calls per customer?](how-do-i-limit-concurrent-calls-per-customer.md) explains the two layers.

## Watch calls

The tenant page shows live calls against the limit, the last 25 calls with the reason for each call that did not connect, and 30 days of usage: calls, completed, turned away at a limit, refused at the account cap, minutes and price. The price is the number Sent reports. The billed legs of a real call record and the sample webhook say `USD`, and the console shows the number without a currency.

The reasons come from two places. A call this app turned away carries its own reason: `concurrent_limit`, `country_not_allowed`, `suspended` or `unsupported`. A call that failed at Sent carries Sent's `reason` from `call.failed`, such as `agent_busy` or `concurrent_call_limit`, with a sentence that says who refused it and what to do.

Caller numbers are personal data. The app stores the other party's country and the number with its middle starred, for example `+1212***0142`, never the whole number.

## Suspend, resume and delete

Suspend turns calls away at once in this app and then turns the number off at Sent with `PATCH /v3/channels/voice/{number}` and `status: "INACTIVE"`, which also stops calls that would reach the agent. If Sent fails, the tenant stays suspended here and the error says Sent still routes calls. Resume turns the number back on first and lifts the suspension only after Sent accepts it.

Delete turns the number off, unbinds the agent, deletes it, deletes the sender profile and removes the tenant and its calls. Each step treats "already gone" as done, so a delete that Sent refused can be run again. On 2026-12-15 Sent deleted a profile that still held an agent with `204`, and afterwards the profile and its agents answered `404`. What Sent does with the phone number when its profile is deleted was not observed, so check the number in the Sent dashboard afterwards.

## Keep the tenant in sync with Sent

`Refresh from Sent` reads the number and the agent again. It updates where calls are routed, which settles a number that was `agent_pending`, and it notices when Sent holds other limits than the console, for example after someone edited the agent in the Sent dashboard. The tenant then shows `Needs attention`, and saving the limits again fixes it.

`Reconcile calls` reads the tenant's recent calls from `GET /v3/voice/calls`, filtered by its number and scoped by `x-profile-id`. It fills in the caller's country for agent calls, which the webhooks do not carry, settles calls Sent reports as ended (an `ended_at`, or a final status), and closes a live call that a list reaching back to it no longer holds, as `failed` with the reason `lost_track`. A call Sent still lists as live is left alone, because it may be live.

`Test the callback` calls `POST /v3/channels/voice/{number}/test`. Sent posts a signed test question to this app and reports whether the answer was valid. The question is flagged `test: true`. The app decides it like a live call and stores nothing. Rotating the callback secret calls `POST /v3/channels/voice/{number}/rotate-secret`. Sent stops signing with the old secret at once, so rotate at a quiet moment.

### Which calls count as live

A call uses one of the tenant's concurrent call slots from the moment the callback admits it. It stops using it when one of these happens:

1. Its `call.completed` or `call.failed` event arrives.
2. Sent's record of it shows it ended: a final status or an `ended_at`. The app reads Sent's record in two places, described below.
3. Nothing has been heard from it for `max_call_seconds` plus five minutes (the stale limit).
4. A list of the tenant's recent calls that reaches back to the call does not hold it, and the call started more than 60 seconds before the read. The call is closed as `failed` with the reason `lost_track`.

Nothing else ends a call's count. In particular a call does not stop counting because it has been quiet or has no `call.answered`: on 2026-12-20 Sent's record of a call between two browser lines on an agent tenant had `answered_at` null and read `INITIATED` while the call was connected, and a first version of this rule that dropped a call after 120 quiet seconds let a second call in beside a connected one. The rule here passed the same live test on 2026-12-20: a call held for 199 s at a limit of 1 kept its slot, and two calls placed during it were turned away (see [limitations](limitations.md#what-was-checked-against-real-sent)).

**The read at the limit.** When a question would be turned away because the tenant is at its limit, and only then, the callback reads Sent's recent calls for the tenant once (`GET /v3/voice/calls` with the tenant's `x-profile-id`, one page of 50 calls, 800 milliseconds at most, the answer reused for 3 seconds), settles every live call that the list shows as ended, or that a list reaching back to it does not hold, and decides again. It writes only the calls this app already holds as live, and waits 1.5 seconds in all at most, which leaves the rest of the callback's 2.5 second budget for the decision. Timed live on 2026-12-21: three decisions at the limit, each including the read, took 561, 590 and 546 ms, and one admitted call 110 ms (the Vercel demo at head `643f52f`, one region, one day, so not a guarantee). A cold start plus the read was not measured together. Questions below the limit never wait for Sent. The decision is made under the tenant's lock in both rounds, so two questions at the same moment at a limit of one still admit exactly one. If the read fails or takes too long, nothing is settled, the local count stands, and the call is turned away. Uncertainty never admits a call. Each decision records how long it took, the read included, and the tenant page shows it as `decided in N ms`. The browser tests assert that a slow list inside the read budget keeps the decision under 1.5 seconds and that a read slower than 800 milliseconds is abandoned at about that time.

A list that came back full (50 calls) may have stopped before the older calls, so it says nothing about a call older than its oldest entry, and such a call keeps counting until it ends or goes stale. The tenant page marks each recent call that counts and says why a call that does not count stopped. A call turned away as busy points at those marks.

## Call from the browser

The tenant page has a panel that places real calls as the tenant's number from the operator's browser. `POST /api/operator/tenants/:id/voice-token` mints a 300 second token with `POST /v3/voice/tokens` for the identity `op-<tenant id>-<line>`, bound to the tenant's number, with the tenant's `x-profile-id`. The route needs the operator session and returns the token as text. The browser registers with `@sentdm/voice-client` and the service worker `/sw.js`, and a call it places is asked about on the tenant's callback and decided by the same code as every other call, and it counts against the limit. Four lines, `A` to `D`, make two pairs that call each other. A call to a country outside the list is turned away before anything rings. See [calling from the browser](browser-calling.md) for what each dial exercises, what was observed and the steps. The panel needs `https://` or `http://localhost`, and the `Permissions-Policy` header allows the microphone for this site.

## Platform setup

`/operator/setup` checks what must be true before the first tenant: the key, the public address, the webhook secret, and that Sent holds a webhook for `<address>/webhooks/sent` that subscribes to `call` events, is active and is inheritable. A webhook that is not inheritable receives only the organization's own events and none of the tenants' calls, so the page marks it blocked. `npm run setup:webhook -- https://your-address` registers the webhook and prints its signing secret once.

## Trying the app offline

`npm run demo` runs everything with no account. It starts a local stand in for Sent ([`scripts/mock-sent.ts`](../scripts/mock-sent.ts)), starts the app with a temporary database, creates three fictional tenants through the app's own API and places nine simulated calls: a call over an agent's limit, a call over a callback tenant's limit, callers from countries outside a list, a hidden caller and a webhook delivered twice. It prints how each call was decided and keeps running until Ctrl+C.

The mock plays two parts. It answers the Sent API routes this app calls, and it plays the voice gateway: `POST /__mock/calls` places a simulated call, asks the app with a signed question or hands the call to the agent, and posts signed `call.*` webhooks. `npm run simulate -- call <number> --peer <number> --count 5` drives it from the command line.

### Where the mock differs from real Sent

- No call is placed and no number is bought. A request with an area code gets a made up number such as `+14155550100`. `MOCK_NEW_NUMBERS=blocked` makes it refuse a new number with `403 BUSINESS_034`, as the real account did while Auto Charge was off.
- It enforces an agent's `max_concurrent_calls` with `agent_busy` and the account cap with `concurrent_call_limit`, because the docs describe both. It does not enforce an agent's `allowed_countries`, because the docs do not say which party Sent matches on an inbound call. Check that against real Sent before relying on it.
- It checks the agent and number rules that matter to this app, not every rule Sent checks. It requires a profile's `short_name` and caps agents per sender profile at 20, as the real API does. It still accepts any E.164 number as a tenant's own, while real Sent accepts only numbers the profile holds.
- Calls are short, billing is a flat sample rate, and the mock keeps its state in memory.
- It reports a number as `agent_pending` until the first read, then `agent`. Real Sent applies the move on the carrier's clock and says calls follow within about an hour.

[Going live](going-live.md) lists what has and has not been checked against the real Sent API.
