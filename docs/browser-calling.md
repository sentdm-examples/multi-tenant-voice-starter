# Calling from the browser

The tenant page has a panel, `Call from the browser`, that places a real call as the tenant's number from the operator's browser. It exists so that the tenant's callback, its limits and its webhooks can be tried without a phone. It uses Sent's voice client, [`@sentdm/voice-client`](https://docs.sent.dm/sdks/voice), and the flow of [Calls From Your App](https://docs.sent.dm/start/guides/in-app-calls).

This panel needs a real Sent account. In `npm run demo` it is on the page, but the voice client talks to Sent's own servers and the offline mock does not stand in for them. On 2026-12-17, in Chromium with notifications allowed, `Register this tab` against the demo asked the app for a token, which the mock issued, and then ended with `Could not register: TOKEN_INVALID` after the client's token exchange to `api.sent.dm` answered `401`. With notifications blocked the panel says so and sends nothing. The one request to Sent in the first case carries only the mock's token.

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
| The tenant's own number | The call leaves through the phone network and comes back to the number. On an agent tenant the agent answers it, and with no agent connected the call fails or goes to the fallback. On a callback tenant its inbound leg is a second call against the limit, so the limit has to be 2 or more | Billed on both legs. Observed on 2026-12-16: 0.012 for the leg out of the browser and 0.018 for the leg that reached the agent, one billed minute each, 0.030 in all |

Other designs were considered and not built. A browser identity bound to another of the account's numbers would send its questions to that number's callback, so nothing of this tenant would be tried. A token bound to the tenant's number is the only way to reach the tenant's callback from a browser.

## What was observed

On 2026-12-16, against the real Sent account, with headless Chromium and a fake microphone and speaker (`--use-fake-device-for-media-stream`), on a local app behind a tunnel and on the Vercel deployment:

- A token was minted for the tenant's number. Registration worked, with the number shown as the one calls go out from.
- A call to `+442079460123` from a tenant that allows US and IN was turned away by the callback. The call record at Sent was `FAILED` with `failure_reason: "rejected"`, and the console showed the country reason.
- Line `A` called line `B`, which answered. Both tabs reported `connected`, then `completed` after the hang up. The Sent record was `COMPLETED`, with a duration and a price, and the console showed the same after the webhooks. Sent asked the callback once for that call.
- With a limit of 1 and a call live between `C` and `D`, a call from `A` to `B` was turned away at the concurrent call limit, and the Sent record was `FAILED` with `rejected`.
- Registering with notifications blocked failed with the sentence "An unexpected calling error occurred." and nothing else that says why. The panel now says that notifications are blocked.
- Registering in a private (incognito) window fails the same way, because Chrome has no Push API there. A browser profile that registers for the first time creates a new instance at Sent, and Sent refused the sixth within an hour with `429`, `Instance creation rate exceeded (count 5 >= limit 5, interval/window: 3600s)`. The SDK reports that as the same unhelpful `UNKNOWN`, and the panel now says what the two usual causes are. A browser profile that is kept registers again without creating an instance. Lines `C` and `D` registered while `A` was refused.
- When the microphone was refused, `Call` showed `MEDIA_PERMISSION_DENIED. Microphone permission was denied.` in the log and placed no call.
- Audio. Two headless Chromium windows on one machine, one with a 440 Hz tone as its microphone and one with 880 Hz, held a call between line `A` and line `B`. Each window measured the remote audio track with an analyser: the window that sent 440 Hz heard a peak at 445 Hz and the other heard 891 Hz, at the same level (RMS 0.038), with 318 to 352 packets received and none lost and a jitter of 0.001 s or less. The same result came from a local app behind a tunnel and from the Vercel deployment. This shows that sound crosses the call in both directions at the right pitch. The connection statistics report a round trip of 0 to 1 ms, so the two windows probably exchanged media directly on the machine, and this does not measure the path over a real network. It does not show that a person hears speech. A person listened later, see [What a person heard](#what-a-person-heard).
- Ringing. Twelve calls from line `C` to line `D` on the local app, eight declined and four answered: all twelve reached the other tab, 1.8 s at the quickest, 2.8 s in the middle and 4.4 s at the slowest. The four answered calls connected after 3.2 to 4.7 s. On Vercel, eight calls: all eight rang, 1.8 s at the quickest, 2.9 s in the middle and 8.2 s at the slowest. In a first Vercel run the other tab was told of the call 13 s after it was placed, and by then the caller's tab had reported `noAnswer`. One of four earlier attempts locally ended `NO_ANSWER` at Sent after about ten seconds. A slow first ring happens, so ring again before suspecting the app.
- The tenant's own number. A call from line `C` to the tenant's number made two call records at Sent: an `inapp` leg from the browser identity to the number, and an `agent` leg from the number to the number. With no agent connected, the agent leg ended `FAILED` with `agent_unreachable` after 2 s and the browser got `Call ended as failed`. With a test agent connected to Sent's `wss://voice.sent.dm/v1/agents/connect` (it answered the pings and said nothing), the call connected, Sent sent `session.start`, and the agent got `session.end` with `caller_hung_up` when the browser hung up. Billed 0.012 plus 0.018.
- A stuck call counted until it went stale. A call between two browser lines whose windows were closed without hanging up was still `INITIATED` at Sent more than 25 minutes later and counted as live here. With a limit of 1, every later call to the tenant was turned away at the concurrent call limit until the call went stale after `max_call_seconds` plus five minutes. A tenant with the default 3600 seconds would have been blocked for over an hour. Lowering `max_call_seconds` to 60 cleared it. The same happened on the Vercel demo on 2026-12-19 and 2026-12-20, and `Reconcile calls` did not clear it. A first fix, which stopped counting a call after 120 seconds with nothing heard from it, was wrong: in a live test on 2026-12-20 on a limit 1 agent tenant, line A called line B and the call was held 164 s (Sent's record `COMPLETED`, 164 s, `answered_at` null), and at about 150 s a call from C to D was not turned away. A browser call to a browser line of an agent tenant has no answered time and no `call.answered`, so it looks quiet while it is connected. That fix is removed. A call now counts until it has ended, until Sent's record shows it ended, or until it is stale, and a question at the limit reads Sent's recent calls first. See [which calls count as live](features.md#which-calls-count-as-live). The rule that replaced it passed the same test live on 2026-12-20: line A called line B and the call stayed connected 199 s at a limit of 1, calls from C to D at about 60 s and about 190 s were turned away (D never rang), and after A hung up a call from C to D connected (4 s, price 0.018).

What the 2026-12-16 runs did not show: that a person hears speech. The tone shows the path and the level, not intelligibility. Calls to phones were not placed.

## What a person heard

On 2026-12-20 a person (the user, not an automated test) listened to a real call through real Sent on the Vercel demo. Two visible Chrome windows, both normal (not incognito) and each with its own browser profile, were registered as line `A` and line `B` of the tenant `Test Business India Desk` (callback routing, limit 3). Each window's fake microphone played a different spoken phrase through the speakers: line `A` a woman saying "Hello from line A", line `B` a man saying "Hello from line B", each repeating about every 9 seconds.

- The person heard both voices, in both directions.
- At the same time each window measured the audio it received with an `AnalyserNode`. Line `A` received speech level audio from line `B` in 59 of 149 samples (peak 0.28), and line `B` from line `A` in 62 of 149 (peak 0.37). Neither window reconnected.
- The call ended `completed`, 31 seconds long, with a price, as a new Completed row on the tenant page (Sent's record). The ring reached the other window after 4.2 seconds.
- Two tabs of one Chrome profile also work. Lines `C` and `D` in two tabs of the same profile connected, and `Answer` appeared after 5.4 seconds.

What this is: synthesized speech, played into the call by each window's fake microphone, heard by a person. What it is not: a human voice into a real microphone.

### Two real phone calls from the panel

On 2026-12-20 a person also answered two real phone calls rung from the panel on the same tenant (callback routing, a real front desk phone, limit 3), driven by a visible Chrome window whose fake microphone played a spoken phrase.

1. Target `A phone number`, the person's own phone. It connected when answered. Speech level audio came back from the phone (22 of 125 samples, peak 0.15). Sent's record: `completed`, 27 s, price 0.0492, an international leg. That amount is observed, not a published price.
2. Target `This tenant's own number`. The call left through the phone network and came back into the tenant's number. Sent asked the app, the app (callback routing) forwarded the inbound leg to the front desk phone, and the person answered. Speech level audio came back (42 of 125 samples, peak 0.27, two remote audio tracks). Sent's records: two legs, outbound `completed`, 25 s, price 0.012, and inbound `completed`, 24 s, price 0.0672.

So the inbound path from the network into a tenant number, and the forwarding of that inbound leg to a real phone, were verified live. The two calls cost about 0.13 in all. The caller Sent saw on the inbound leg was the tenant's own US number, not a foreign caller, so this says nothing about Sent's own `allowed_countries` on a foreign inbound caller or about what a turned away caller hears. A call from a separate real handset into the number is in the [manual test plan](manual-test-plan.md).

A lesson from the first run. It used shorter phrases, and line `A`'s phrase mostly played while the call was still ringing. The person heard one voice only. The fake microphone starts when the call is placed, not when the other side answers, so a short phrase can play before anyone has answered. Use phrases that repeat every few seconds for at least the length of the call, as the second run did, or talk into a real microphone.

## Try it by hand

1. Open the console, sign in, and open the tenant. Press `Test the callback` once and expect `ok`.
2. In tab 1, leave `This tab is` on `Browser line A` and press `Register this tab`. Allow notifications when the browser asks. The log reads `Registered. Calls placed here go out from <the tenant's number>.`
3. Open the same tenant in tab 2, choose `Browser line B`, and register it too. Use headphones in both, or the tabs will hear each other through the speakers.
4. In tab 1, leave `Call` on the partner line and press `Call`. Allow the microphone. Tab 2 shows `Incoming call from op-...-a`: press `Answer` and allow the microphone. Talk, then press `Hang up`.
5. On the tenant page the call shows within a few seconds as `Completed`, with its length and price. If tab 2 shows nothing after ten seconds, press `Hang up` in tab 1 and call again. Both tabs can be in one browser profile, but use a normal window, because a private window cannot register.
6. To see a country turned away, choose `A phone number` in tab 1, type `+442079460123` and press `Call`. The call fails at once and the tenant page lists it as `Turned away: the other party's country is not in the allowed list.` Nothing rings and nothing is charged.
7. To see the concurrent call limit with a limit of 1, register tabs 3 and 4 as `C` and `D`. Hold the `A` to `B` call, call from `C` to `D`, and read `Turned away at the concurrent call limit.`

## Limits of the panel

- Operator only. A token is bound to one tenant's number, and there are no tenant users.
- Minting a token binds its identity to the number. The four identities of a tenant are bound again each time a token is minted.
- A call to a phone is billed and has no length limit here, because the callback contract has none for `connectToNumber`; Sent caps the leg by the balance. `max_call_seconds` is enforced by Sent on agent calls only.
- The SDK's `pubnub` dependency is aliased to its browser build in `next.config.ts`, because the server render of a client component resolves its imports and the Node build of `pubnub` cannot be bundled.
