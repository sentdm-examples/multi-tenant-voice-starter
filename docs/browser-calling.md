# Calling from the browser

The tenant page has a panel, `Call from the browser`, that places a real call as the tenant's number from the operator's browser. It exists so that the tenant's callback, its limits and its webhooks can be tried without a phone. It uses Sent's voice client, [`@sentdm/voice-client`](https://docs.sent.dm/sdks/voice), and the flow of [Calls From Your App](https://docs.sent.dm/start/guides/in-app-calls).

## How it works

1. The operator signs in and opens a tenant that has a number. The panel needs a secure context: `https://`, or `http://localhost`. Over plain http the browser hides the microphone and the service worker, and the panel says so.
2. `Register this tab` asks the app for a voice token with `POST /api/operator/tenants/:id/voice-token`. The route needs the operator session. It calls `POST /v3/voice/tokens` with the organization key and the tenant's `x-profile-id`, with the identity `op-<tenant id>-<line>`, the tenant's own number and a lifetime of 300 seconds, and returns the token as text. The key never reaches the browser. The SDK asks for a new token at 80% of the lifetime.
3. The SDK registers the page and the service worker [`public/sw.js`](../public/sw.js), a copy of the file the SDK ships (a test checks that they match). Registering also asks the browser for the notification permission, which is how a call placed to this tab reaches it.
4. `Call` opens the microphone and places the call. Sent asks the tenant's callback what to do, with `number` set to the tenant's number, `direction` `outbound`, `from` the browser identity and `to` what was dialed. The callback decides it with the same code as every other call: the dialed country against the tenant's list, the tenant's concurrent calls, suspended or not. Then it answers `connectToUser` for another browser line or `connectToNumber` for a phone.
5. The call is a record at Sent and sends `call.*` webhooks with the tenant's profile id, so it shows on the tenant page with its status, length and price, and counts against the live limit until it ends.

The microphone is allowed for this site by the `Permissions-Policy` header (`microphone=(self)`). Camera and location stay off.

## Four lines, two pairs

A tab picks a line, `A` to `D`. Each line is one voice identity bound to the tenant's number. The lines come in pairs: `A` and `B` call each other, and so do `C` and `D`. A second pair is there so that one operator can hold two calls at once, which is how the concurrent call limit is tried.

## What to dial

| Dial | What it exercises | Cost |
| --- | --- | --- |
| The partner line, in another tab | The token, the registration, a signed question on the tenant's callback, `connectToUser`, the live count, and the call webhooks. Real audio between two tabs | Billed by the minute. Observed on 2026-12-16: one minute at 0.018 (USD, from the call record) for a call of 7 to 19 seconds |
| A phone number outside the tenant's countries | The country rule. The callback answers `reject` before anything rings, and the call ends as `failed` with `rejected` at Sent | Nothing |
| A second pair, while the first call is live and the limit is 1 | The concurrent call limit. The callback answers `reject` with `busy`, the console shows `Turned away at the concurrent call limit.` | Nothing for the turned away call |
| A phone number in a listed country | The callback answers `connectToNumber` and Sent dials it, from the tenant's number | Billed by the minute at the destination's rate. It rings that phone, so use a number you hold. Not tried |
| The tenant's own number | The call leaves through the phone network and comes back to the number. On an agent tenant the agent answers it, and with no agent connected the call fails or goes to the fallback. On a callback tenant its inbound leg is a second call against the limit, so the limit has to be 2 or more | Billed on both legs. Not tried |

Other designs were considered and not built. A browser identity bound to another of the account's numbers would send its questions to that number's callback, so nothing of this tenant would be tried. A token bound to the tenant's number is the only way to reach the tenant's callback from a browser.

## What was observed

On 2026-12-16, against the real Sent account, with headless Chromium and a fake microphone and speaker (`--use-fake-device-for-media-stream`), on a local app behind a tunnel and on the Vercel deployment:

- A token was minted for the tenant's number. Registration worked, with the number shown as the one calls go out from.
- A call to `+442079460123` from a tenant that allows US and IN was turned away by the callback. The call record at Sent was `FAILED` with `failure_reason: "rejected"`, and the console showed the country reason.
- Line `A` called line `B`, which answered. Both tabs reported `connected`, then `completed` after the hang up. The Sent record was `COMPLETED`, with a duration and a price, and the console showed the same after the webhooks. Sent asked the callback once for that call.
- With a limit of 1 and a call live between `C` and `D`, a call from `A` to `B` was turned away at the concurrent call limit, and the Sent record was `FAILED` with `rejected`.
- Registering with notifications blocked failed with the sentence "An unexpected calling error occurred." and nothing else that says why. The panel now says that notifications are blocked.
- When the microphone was refused, `Call` showed `MEDIA_PERMISSION_DENIED. Microphone permission was denied.` in the log and placed no call.

What this did not show: nobody listened. The fake devices feed a test tone and play to nothing, so this shows signaling, the callback and the records, not audio. A person with a microphone and headphones has to confirm that two tabs hear each other. Calls to phones, and calls to the tenant's own number, were not placed. One of four attempts to ring a registered tab did not reach it and ended as `NO_ANSWER` after about ten seconds. The other three did, so ring again before suspecting the app.

## Try it by hand

1. Open the console, sign in, and open the tenant. Press `Test the callback` once and expect `ok`.
2. In tab 1, leave `This tab is` on `Browser line A` and press `Register this tab`. Allow notifications when the browser asks. The log reads `Registered. Calls placed here go out from <the tenant's number>.`
3. Open the same tenant in tab 2, choose `Browser line B`, and register it too. Use headphones in both, or the tabs will hear each other through the speakers.
4. In tab 1, leave `Call` on the partner line and press `Call`. Allow the microphone. Tab 2 shows `Incoming call from op-...-a`: press `Answer` and allow the microphone. Talk, then press `Hang up`.
5. On the tenant page the call shows within a few seconds as `Completed`, with its length and price. If tab 2 shows nothing after ten seconds, press `Hang up` in tab 1 and call again.
6. To see a country turned away, choose `A phone number` in tab 1, type `+442079460123` and press `Call`. The call fails at once and the tenant page lists it as `Turned away: the other party's country is not in the allowed list.` Nothing rings and nothing is charged.
7. To see the concurrent call limit with a limit of 1, register tabs 3 and 4 as `C` and `D`. Hold the `A` to `B` call, call from `C` to `D`, and read `Turned away at the concurrent call limit.`

## Limits of the panel

- Operator only. A token is bound to one tenant's number, and there are no tenant users.
- Minting a token binds its identity to the number. The four identities of a tenant are bound again each time a token is minted.
- A call to a phone is billed and has no length limit here, because the callback contract has none for `connectToNumber`; Sent caps the leg by the balance. `max_call_seconds` is enforced by Sent on agent calls only.
- The SDK's `pubnub` dependency is aliased to its browser build in `next.config.ts`, because the server render of a client component resolves its imports and the Node build of `pubnub` cannot be bundled.
