# What should I test by hand before I trust this repo?

Run the ten minute offline smoke test first, then the live test with a real Sent account, then the checks that only a person with headphones and a phone can make. The automated suite and the offline demo prove the logic. They cannot prove that you hear a caller, that a separate handset rings, or that a call from another country is handled the way you expect. [The testing record](testing-record.md) says what was already run and on which day.

Nothing in this plan needs a model key. This repository calls no model and holds no voice agent runtime. The agent that talks to a caller is your own program, for example [ai-voice-receptionist](https://github.com/sentdm-examples/ai-voice-receptionist), and it has its own costs.

## What the browser suite already covers

`npm run e2e` runs most of Part 1 in real browsers, so a person need not repeat it for every change: the tenant list and its numbers (step 3), the reasons on Lakeside Fitness and Maple Street Dental (step 4), simulated calls and their counts (step 5), Test the callback, Suspend and Resume with the number turned off at the mock (step 6), and creating and deleting a tenant through the form (step 7). It adds what a person would not check by hand: the failure paths of Sent's call list, the two simultaneous questions at a limit, sign in, lockout, authorization, XSS, the keyboard and an accessibility scan. Run Part 1 by hand once on a new machine, or when a page looks different, because a test checks text and state and a person sees the page. In Part 3, the panel's own sentence for blocked notifications (check 6) is tested in Chromium: the permission is set to denied and the page is asked to register. A real prompt in Chrome and Safari, an allowed tab that registers, and every audio check stay with a person. The list of what the suite cannot show is in [limitations](limitations.md#what-the-offline-browser-suite-covers-and-what-it-cannot).

## What you need

| For | You need |
| --- | --- |
| Part 1, offline | Node.js 22.13 or later, `git`, a browser. No account, no key, no phone |
| Part 2, live | A Sent account with an organization API key, Auto Charge turned on (Billing in the dashboard), a balance above zero, and voice calls available on the account. A way to give your laptop a public https address, such as ngrok or a Cloudflare tunnel. Two phones: one to dial from and one that acts as the tenant's desk phone, both numbers you own |
| Part 3, by hand | Headphones, two browser tabs in a normal (not private) window, a handset in your own country, and for the country check a handset or a VoIP line in another country |

Every number below in angle brackets is yours. Do not put a real phone number or a key into a file in the repository, and do not commit `.env`.

## Part 1. Offline smoke test, ten minutes

1. Check the version: `node -v`. Pass: `v22.13` or later.
2. Install and start the demo:

   ```bash
   git clone https://github.com/sentdm-examples/multi-tenant-voice-starter.git
   cd multi-tenant-voice-starter
   npm install
   npm run demo
   ```

   Pass: after the first compile the output lists three tenants (Maple Street Dental, Lakeside Fitness, Harbor Realty) and nine simulated calls, ends with `Press Ctrl+C to stop the demo and delete its temporary files.`, and prints the console address and the password `operator-demo-passphrase`. Fail: any error line. If port 3000 or 4010 is taken the demo takes the next free port and prints it. Where to look: re-run with `npm run demo -- --verbose`.

3. Open the console address, sign in, and read the Tenants page. Pass: `3 tenants`, `3 ready`, `0 needs attention`, `9 calls, 30 days` and `5 turned away`, and Platform setup reads `4 of 4 done`. Fail: a tenant that is not `Ready`, or a blank page. Where to look: the terminal that runs the demo.
4. Open Lakeside Fitness. Pass: its limit reads `1`, its countries `US`, and Recent calls lists `Turned away at the concurrent call limit.` for the second caller and `Turned away: the other party's country is not in the allowed list.` for the caller from London. Open Maple Street Dental. Pass: one call shows `The tenant's agent already had its maximum concurrent calls. Sent turned the call away at the limit.`
5. In a second terminal, in the same folder, place more simulated calls. Use a number from the Tenants page:

   ```bash
   npm run simulate -- state
   npm run simulate -- call +16175550102 --peer +442079460123 --count 4 --duplicate
   ```

   Pass: the first command lists the mock's numbers and `calls`, and the second prints one line per call with `connected` or `rejected`. Reload Harbor Realty. Pass: the new calls are listed, a call delivered twice (`--duplicate`) is counted once, and its live count never exceeds its limit of 3. The output also says `.env not found. Continuing without it.`, which is expected in the demo.
6. On a tenant page press `Test the callback`. Pass: the page shows `ok`. Press `Suspend` and confirm, place a call to that tenant's number with `npm run simulate -- call <that number> --peer +12025550111`, and read the line it prints. Pass: the outcome is `number_off`, because suspending turns the number off at Sent, and the tenant reads `Suspended. Calls are turned away.` Press `Resume`.
7. Create a tenant: `New tenant`, a name, `This app`, a front desk number such as `+12125550199`, then `Create tenant`. Pass: `<name> is created`, status `Ready`, and a number. Open it and press `Delete`. Pass: the tenant is gone from the list.
8. Press Ctrl+C in the demo terminal. Pass: the process exits and the temporary database is removed.

The panel `Call from the browser` is on the tenant page in the demo, and it cannot register there: the voice client contacts Sent's own servers, which the mock does not stand in for. Pressing `Register this tab` sends one request to `api.sent.dm` with the mock's token, and ends with `TOKEN_INVALID`. Skip it in Part 1. Pass for Part 1 is steps 1 to 8.

## Part 2. Live test with a real Sent account

This part creates real resources at Sent and costs money. Read [Risks and costs](#risks-and-costs) first. Use a test account if you have one. Keep every tenant name recognisable, for example `manual-test-1`, so you can find it afterwards.

### 2.1 Configure

1. In the Sent dashboard turn on Auto Charge (Billing), make sure the balance is above zero, and create an organization API key. Pass: you hold a key. Fail: a later request answers `403 BUSINESS_034` (Auto Charge or another readiness item missing) or `403 BUSINESS_023` (voice calls not enabled for the account, ask support@sent.dm).
2. Start a tunnel to port 3000 and note its https address, `https://<tunnel host>`. Use the production address of a host, not a preview address that puts a sign in page in front of the app, because Sent cannot pass one.
3. Configure the app in live mode:

   ```bash
   export SENT_DM_API_KEY=<your organization key>
   npm run init -- --public-url https://<tunnel host> --live
   npm run dev
   ```

   Pass: `Wrote .../.env`, then `Ready` from `next dev`. The generated operator password is in `.env` as `OPERATOR_PASSWORD`. `npm run init` never prints it. If you set the key after `init`, put it in `.env` as `SENT_DM_API_KEY`.
4. In a second terminal register the webhook and save its secret, then restart `npm run dev`:

   ```bash
   npm run setup:webhook -- https://<tunnel host> --write-env
   ```

   Pass: the script prints that it registered a webhook, and `.env` now holds `SENT_DM_WEBHOOK_SECRET`. The secret is shown once. Fail: `A webhook for ... already exists`, run it again with `--force`.
5. Open `https://<tunnel host>/operator`, sign in, open `Setup`. Pass: all four items read done (organization key, public address, webhook secret, call webhook). Fail: the item that is open says what to do next. Where to look: the `Setup` page, then the terminal of `npm run dev`.

### 2.2 Create a callback tenant and call it from a phone

6. `New tenant`. Name `manual-test-1`, `This app`, front desk number `<your desk phone, E.164>`, max concurrent calls `1`, allowed countries your own country's code (for example `US`), and an area code if you want one. Press `Create tenant`. Pass: after up to about 30 seconds the tenant is `Ready` with a new US number. Fail: status `failed` with a sentence that names the cause. Fix the cause and press `Retry setup`. A request for a new number is billed or reserved by Sent, so create one tenant only.
7. On the tenant page press `Test the callback`. Pass: `ok`. Fail: `http_error` with `401` means the callback secret does not match. Where to look: the tenant's `Callback secret` check and the dev terminal.
8. From the dial phone, call the tenant's number. Pass: the desk phone rings and, once answered, you hear the caller. The tenant page lists the call within a few seconds, with `Answered by` this app and, after hang up, its length and price. Fail: nothing rings. Where to look: `Recent calls` for a reason, the call webhooks (`Setup` should still be 4 of 4), and the tunnel's request log for `POST /voice/callback`.
9. Limit: with the first call still up, call the number again from another phone. Pass: the second call is turned away, and the tenant page says `Turned away at the concurrent call limit.` With no third phone, use lines `C` and `D` of the browser panel instead, as in step 7 of [Try it by hand](browser-calling.md#try-it-by-hand).
10. Hidden caller: dial with your caller ID hidden. The code and the offline demo turn the call away as declined, because the app fails closed for a hidden caller. This was not observed on a real line, so write down what the tenant page shows, or that no call reached it.

### 2.3 Create an agent tenant and read how Sent treats a foreign caller

11. `New tenant`, name `manual-test-2`, `A voice agent`, allowed countries `US` (or your own country), no agent address. Pass: `Ready`. The number reads `Provisioning` until Sent reports `agent`. Press `Refresh from Sent` until it does. Sent says this takes up to about an hour.
12. Call the number from a handset in your own country, with no agent connected. Pass: the call ends as `FAILED` with `agent_unreachable` after a couple of seconds, because no agent program is connected. This confirms the call reached the agent route.
13. Call the same number from a handset or VoIP line in a country that is not on the list. Press `Reconcile calls` on the tenant page, which fills in the caller's country, and read the call. This is an observation, not a pass or fail, because Sent's docs do not say whether an inbound caller's country is matched against `allowed_countries`. If the call fails with a reason other than `agent_unreachable`, Sent filtered the caller. If it ends as `agent_unreachable`, Sent did not filter, and the country rule for an agent tenant needs your own agent program or a callback tenant. Write down the failure reason. Please also report it in an issue.

### 2.4 Change, suspend, rotate, delete

14. Set the limit of `manual-test-1` to `2` and save. Pass: the page says the limits are in sync. Press `Suspend` and confirm, then call the number. Pass: the desk phone does not ring and the tenant reads `Suspended. Calls are turned away.` Press `Resume`. Pass: the next call rings the desk phone. Press `Rotate callback secret` and confirm, then `Test the callback`. Pass: `ok`.
15. Delete both tenants (see Cleanup).

## Part 3. What only a person can verify

| Check | Why it cannot be automated | How | Pass |
| --- | --- | --- | --- |
| 1. Audio between two tabs | Verified by a person on 2026-12-20 with a fake microphone playing speech: both synthesized voices were heard in both directions in a real call through real Sent on the Vercel demo ([what was heard](browser-calling.md#what-a-person-heard)). A real microphone and a real handset are still unverified. A tone test or a recording cannot tell you how a voice sounds to a person | Repeat it with your own voice. Open the tenant in two tabs of a normal window, wear headphones, register line `A` in one and line `B` in the other, press `Call` in `A`, `Answer` in `B`, and talk both ways. If you use a fake microphone, make each phrase repeat every few seconds for the whole call, because the fake microphone starts when the call is placed and a short phrase can finish while the call is still ringing. [Calling from the browser](browser-calling.md#try-it-by-hand) has the click by click steps | You hear the other tab clearly in both directions, and the tenant page shows the call as `Completed` with a price |
| 2. A call into the tenant number from the network | Verified by a person on 2026-12-20 through the browser panel's own-number call: the call left through the phone network, came back into the tenant's number, and Sent asked the app ([what was seen](browser-calling.md#two-real-phone-calls-from-the-panel)). A call from a separate real handset is still not observed. A call placed from the panel does not need a handset, but the caller it shows is the tenant's own number | Use target `This tenant's own number` in the browser panel, with the front desk set to a phone you hold, and answer. For a separate handset, Part 2, step 8 | The desk phone rings, both people hear each other, and the console shows the call |
| 3. Forwarded call audio and caller ID | Verified by a person on 2026-12-20 through the same own-number call: the app forwarded the inbound leg to the front desk phone and the person answered, and speech level audio came back. A call from a separate real handset is still not observed, and what the desk phone shows as caller ID was not recorded | Part 2, step 8, or the own-number call of check 2, and read the caller ID on the desk phone | You hear both sides, and the desk phone shows a number you recognise |
| 4. What a turned away caller hears | Sent answers a rejected call with `busy` or `declined`, and what the carrier plays is not observable from the API | Part 2, steps 9, 10 and 13 from a real handset. Listen | Record what you hear. There is no expected answer in the docs |
| 5. A caller from another country | The browser's caller on the own-number call is the tenant's own US number, so it cannot give a foreign caller. The only ways to get one are a handset or a Sent number from another country. Sent's own `allowed_countries` on a foreign inbound caller (agent tenants) and what a turned away caller hears (check 4) are still unobserved | Part 2, step 13, and for a callback tenant a call from that line to `manual-test-1` | A callback tenant turns the caller away with `Turned away: the other party's country is not in the allowed list.` For an agent tenant record what Sent did |
| 6. Browser permission prompts | The earlier runs used headless Chromium with the permissions granted | Part 3, check 1 in Chrome and in Safari, with notifications blocked once | Blocked notifications show the panel's own sentence, not a generic error. Allowed, the tab registers. A private window cannot register |
| 7. Deploy with the Render button | It creates a billed service, and the button clones the default branch, so it works only after this code is merged. No Render service was ever created for this repository | After the merge press the button in the README, enter the three prompted values (`pending` for the webhook secret), then Part 2, step 4 with the Render address, set the secret on Render and redeploy | `/healthz` answers 200 on the service address, Platform setup reads 4 of 4 done, and a tenant can be created |
| 8. Deploy with the Vercel button | Same reason. A throwaway CLI deploy worked, the button itself was never pressed | After the merge press the button, choose a Neon database, fill in the five variables, use the production address of the project, then Part 2 step 4 | Same as check 7 |
| 9. The number after delete | Sent does not document what happens to a number when its sender profile is deleted | Delete a tenant, then look at the numbers in the Sent dashboard and at Billing | Write down whether the number is gone, listed or still billed |
| 10. A long call between two browser lines at a limit of one | Verified live on 2026-12-20 with a 199 s call at a limit of 1, on the Vercel demo with head `800c7e2` and fake microphones: line `A` called line `B` and stayed connected 199 s (Sent's record `COMPLETED`, price 0.072), calls from `C` to `D` at about 60 s and about 190 s were turned away and `D` never rang, and after `A` hung up the next `C` to `D` call connected. The first fix, a 120 second window, failed the same test live and was removed. A lost end webhook, a failed read and a call that Sent no longer lists were not exercised live. Timed live on 2026-12-21 on the Vercel demo running head `643f52f` (region as deployed, `iad1`), tenant `v14-e2e Vercel Dental` (agent routing, limit 1) against real Sent: with line A calling line B, three calls from C to D at the limit were each turned away, and the call detail `decision_ms` recorded 561 ms, 590 ms and 546 ms, each including the read of Sent's call list at the limit. A normal admitted call recorded 110 ms. All are well inside Sent's 2.5 s wait and inside the app's 1.5 s budget. The sample is three calls at the limit and one admitted call, in one region on one day: it is not a latency guarantee. A cold start plus the read was not measured together, and after Vercel idle gaps a cold callback took 1.6 s on its own (2026-12-16), so the two could approach the budget. | To repeat it, give an agent tenant a limit of 1. Call from line `A` to line `B`, answer, and keep the call open for at least three minutes. During the call call from `C` to `D`, once at one minute and once after three. Then hang up `A`, wait a few seconds, and call from `C` to `D` again | Both calls from `C` to `D` during the `A` to `B` call are turned away at the concurrent call limit. After the hang up the next `C` to `D` call rings. Then close the `A` and `B` windows during another call without hanging up, wait for `max_call_seconds` plus five minutes at most, and read that the tenant takes calls again |
| Walkthroughs run by Playwright | A script is not a person: these checks stay open for checks 4 to 9, and for a real screen reader and a real iPhone. Firefox, WebKit and WebKit with an iPhone 13 profile run a smoke subset in CI | The offline suite runs the console walkthroughs in Chrome (headless in CI, `npm run e2e:headed` for a visible window), and the dated live runs in [limitations](limitations.md#what-was-checked-against-real-sent) were scripted, apart from 2026-12-20, where the owner listened and answered two phone calls | Nothing here replaces a person doing the check |

Not applicable to this repository: delivery of text messages, carrier handling of STOP, and quiet hours on a line. It places and answers voice calls only. The sibling [multi-tenant-messaging-starter](https://github.com/sentdm-examples/multi-tenant-messaging-starter) covers texts.

## Risks and costs

| Item | What is known |
| --- | --- |
| A new number | A new US number is requested from Sent when a tenant is created. No Sent page read for this repository states a price, so the cost is unknown. Check Billing before and after. Create as few tenants as you can |
| Calls | Billed by the minute, and a call of a few seconds was billed one minute. Observed on 2026-12-16: 0.018 for a call between two browser lines, and for a browser call to the tenant's own number 0.012 for the leg out and 0.018 for the leg in. Observed on 2026-12-20: a call from the browser to a phone abroad cost 0.0492 (27 s), and a browser call to the tenant's own number that was forwarded to a front desk phone abroad cost 0.012 for the leg out and 0.0672 for the leg in (25 s and 24 s), about 0.13 for the two calls. These are observed amounts, not published prices. A forwarded call has two billed legs. Declined and turned away calls cost nothing |
| Balance | Calls need a balance above zero and fail with `insufficient_balance` otherwise. Auto Charge is required for a new number |
| Render | About 13 US dollars a month at Render's prices read on 2026-12-17: 7 for the `0.5c-512mb` web service, 6 for the `0.1c-256mb` database, and 0.30 per GB a month for the database's storage. It is not a free tier. Render's free web service spins down after 15 minutes without traffic, and its free database expires 30 days after creation |
| Vercel and Neon | The price depends on your plans and was not checked |
| Model key | None is needed by this repository. A voice agent program you connect has its own model and speech costs |
| Real numbers in files | Keep keys, `whsec_` secrets and phone numbers out of the repository. `.env` is ignored by git |
| Stuck calls | A call whose windows are closed without hanging up counts as live until Sent's record shows it ended, which the app reads when a question would be turned away at the limit and when you press `Reconcile calls`, or until it goes stale after `max_call_seconds` plus five minutes. With a limit of 1 the tenant can be blocked until then, if Sent's own record keeps saying the call is live |

## Cleanup

1. Delete each test tenant with `Delete` on its page. It turns the number off, deletes the agent and the sender profile, and removes the tenant. It took about 26 seconds when it was observed.
2. In the Sent dashboard check the numbers and Billing, and release a number that is still listed if you do not want it. What Sent does with a number after its profile is deleted was not observed.
3. Delete the webhook for your tunnel address in the Sent dashboard, or run `npm run setup:webhook -- https://<tunnel host> --force` once to replace it before you stop using that address.
4. Stop `npm run dev` and the tunnel, and delete `.env`, which holds the organization key and the secrets.
5. Remove any Render service, Vercel project and database you created for the test.

## Record the result

Write down the date, the commit (`git rev-parse --short HEAD`), each step you passed, and for every failure the status text on the page and the line in the terminal. For the observations of Part 2 step 13 and Part 3 checks 4, 5 and 9, write what you saw. They are the facts this repository does not have yet.
