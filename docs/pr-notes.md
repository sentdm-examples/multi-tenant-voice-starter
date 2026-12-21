# Notes from the pull request

This page holds the long form record that used to sit in the pull request description: what the pull request adds, what was run, what was observed live on real Sent with dates, decisions for the reviewer, and the live resources that exist. The short summary is in the pull request description. The tested table is in the [README](../README.md#tested-and-not-tested), and the open items are in [limitations](limitations.md) and the [manual test plan](manual-test-plan.md).

Correction on 2026-12-21, from a run of the head `771b182`: the unit suite has 513 tests, not the 504 named in the text below. On SQLite 510 pass and 3 are skipped (the Postgres only tests). On Postgres 17 in CI all 513 pass. Lint, the prose lint and the typecheck pass.

## What this adds

A multi-tenant voice platform starter on Sent, in TypeScript and Next.js 16. One tenant is one Sent sender profile with its own voice agent (or this app as the callback), its own phone number and its own call limits: `max_concurrent_calls`, `allowed_countries` and `max_call_seconds`. An operator console creates and manages tenants and shows each tenant's live calls, the calls it turned away and why.

- Signed voice callback (`POST /voice/callback`): verifies each question with the secret of the number it names, over the raw bytes, then decides it from the database alone against the tenant's country list and concurrent call limit, inside the 2.5 seconds Sent allows.
- Signed webhook (`POST /webhooks/sent`): one inheritable `call` webhook delivers every tenant's events. Each event id is applied once, calls only move forward, and the live count follows.
- Tenant lifecycle against the real Sent API with `x-profile-id` on every voice request: create (profile, agent, number, each step saved and retried from where it stopped), change limits (written to the agent first), suspend, resume, rotate the callback secret, refresh, reconcile, delete.
- Browser calling: a `Call from the browser` panel on the tenant page that places real calls as the tenant's number with `@sentdm/voice-client`, behind an operator only token route. Two tabs can call each other, a call to a country outside the list is turned away, and a second call over the limit is turned away as busy. The panel copy explains each control (a 3 step "How to use" and a line under each control).
- Screenshots: eight, all 16:10 at 2880 by 1800 (a 1440 by 900 view at twice the density), light theme, from `npm run demo` with its fictional data, none a full page capture, each under 110 KB. The README shows them as an even grid of two columns by four rows with a caption under each. `docs/flow.svg` had text running out of its boxes and is fixed.
- One click deploy: a Render button (`render.yaml`: a Docker web service on `0.5c-512mb` and a private Postgres database on `0.1c-256mb`, about 13 US dollars a month at Render's prices of 2026-12-16, not a free tier) and a Vercel button (clone, a Neon database through the Vercel integration, and the five variables to enter). `SENT_SANDBOX` is `true` in the Render blueprint and asked for by the Vercel button. The webhook secret comes in a documented second step. The app reads its address from `RENDER_EXTERNAL_URL`, as it does from `VERCEL_PROJECT_PRODUCTION_URL`. The buttons clone the default branch, so they work only after this PR is merged.
- Docker fix: an image built from a checkout with 600 file modes left `public/` (the font and `sw.js`) readable by root only, and the app runs as `node`. The Dockerfile now has `chmod -R a+rX /app`.
- Vercel fix: `vercel.json` lost its `framework` key. With `render.yaml` present Vercel's CLI reads the repo as services and refused the deploy (``The top-level property `framework` cannot be used with `services` ``); the same tree without the key deployed to a throwaway project, which was deleted.
- SQLite or Postgres behind one `Store` interface, an offline mock of Sent and of the voice gateway (`npm run demo` runs everything with no account and places simulated calls), Dockerfile, `vercel.json`, CI with Postgres, CodeQL and dependency review.
- Docs: README, architecture, features, security, going live, browser calling, FAQ, six question guides, a manual test plan, a comparison page and screenshots.

Sent only issues new US numbers, so the number a tenant gets is a US number. A tenant can also bring a number its own sender profile already holds.

## What was run

- `npm run check` on this head: typecheck (app, scripts, tests), Biome lint, the prose lint, 504 tests (502 pass, 2 skipped on SQLite: the two Postgres only tests), `npm audit` with 0 vulnerabilities, and `npm run build`. The same suite on Postgres 17 in CI: 504 pass. CI on the head runs both: build (typecheck, lint, prose, tests on SQLite and on Postgres 17, audit, build), CodeQL and dependency review all pass, and code scanning shows 0 alerts for the head. CI caught one bug in my tests on its first run (two tests opened a second test app, which collides on Postgres); it is fixed in the last commit.
- The scrub before this PR: no `whsec_` literal in the tree (`git grep -n -E 'whsec_[A-Za-z0-9+/=]{8,}'` prints nothing; tests build secrets at run time, and the published Standard Webhooks vector is split in two parts), no real phone number, no account number or live id.

## What was observed live on real Sent

Real organization account, app on a laptop behind a tunnel and later on Vercel with a throwaway Neon Postgres database. The test account is not named here and every test resource was prefixed and cleaned up, except the ones listed at the end.

2026-12-15:
- Profile, agent and limits through `x-profile-id`: created, read back, changed and deleted. `allowed_countries: null` clears the list, an empty list is refused, a partial `limits` object resets the keys it leaves out, `max_concurrent_calls` accepts 1 to 50, and the agent cap is 20 per sender profile (so it does not cap the number of tenants).
- Webhook registered by `npm run setup:webhook` (`call`, inheritable, version 2), duplicate refused, `--force` replaces. Sent's six sample `call.*` events arrived signed through the tunnel and verified.
- Real call records of the account (71 read only) parsed by the app's mapping. The callback test endpoint returned the signed question shape.
- Bugs this found and fixed in this PR: the profile request lacked the required `short_name`; Sent answers a sandbox profile create with an id that does not exist; a `403` was shown as a bad API key.

2026-12-16, after Auto Charge was turned on (every request for a new number had answered `403 BUSINESS_034` with only `billing_auto_charge` missing):
- A tenant with a new US number reached `ready`. Read back at Sent: number `ACTIVE`, routed to the agent, callback URL set, the agent's limits as configured. `Test the callback` returned `ok`, so Sent's signed question passed the app's signature check with the stored per number secret.
- Browser calls, locally and on Vercel, in headless Chromium with a fake microphone: registration with a minted voice token; a call to a country outside the list turned away before anything rang (Sent record `FAILED`, `rejected`); a call between two browser lines that completed with a price of 0.018 and arrived as webhooks attributed to the tenant by `payload.account_id`; a call turned away at the concurrent call limit.
- Vercel production deployment with Neon: sign in, platform setup, webhook, tenant creation (about 30 seconds, so the API route has `maxDuration` 60), `Test the callback` `ok` after seven idle minutes. This found a real bug: a session scoped Postgres advisory lock leaked behind the PgBouncer of a pooled Neon address and hung every request. The schema lock is now transaction scoped, with a test.

## What was NOT observed

- A human voice into a real microphone. On 2026-12-20 a person did hear synthesized speech in both directions, played by each window's fake microphone (see the 2026-12-20 section below), and answered two real phone calls rung from the browser panel.
- A call into a tenant number from a separate real handset. The own-number call of 2026-12-20 came in through the phone network, but its caller was the tenant's own US number. So Sent's own `allowed_countries` on a foreign inbound caller, and what a turned away caller hears, are unobserved. A browser cannot give a foreign caller: only a handset or a Sent number from another country can.
- What deleting a sender profile does to its phone number, and what a number costs. No number price is stated anywhere. The per call amounts below are observed, not published.
- Whether another account has voice enabled without asking support@sent.dm.
- A Render deploy (no service was created; `render.yaml` passes Render's published JSON schema and a test), and a real click on either deploy button.
- A linux/amd64 image was built and run under emulation with Postgres, but never on Render.
- Any model call. This repository has no model, and no key was used.
- The stuck-call rule (below) against real Sent. It is tested against the offline mock and in CI on SQLite and Postgres.

## Decisions for the reviewer

- Country rule: Sent's docs call `allowed_countries` "the countries the agent may call" and do not say which party is matched on an inbound call. This app matches the caller on an inbound call and the dialed number on a call the tenant's app places, and fails closed for a hidden caller or an unknown country. Please confirm that is the intended reading.
- One agent per tenant, because the limits live on the agent. Sent caps agents per sender profile (20), so each tenant is its own profile.
- Voice enablement: the saved voice page says to contact support@sent.dm and the live concept page says calls are on every account. The docs here say both and the test account worked without a visible request.
- `docs/compare.md`: the Twilio, Vapi, Retell and Telnyx columns come from their public docs read on 2026-12-16 and again on 2026-12-17 (Twilio subaccounts and dialing permissions, Vapi and Retell concurrency, Telnyx concurrent limits) and say "not checked" where I did not find a statement. Please check those facts.
- The browser panel places billed calls (about 0.018 per started minute observed) for the signed in operator only. A call to a phone is billed by the minute and has no length limit in this app, because the callback contract has none for `connectToNumber`.
- `package.json` overrides `basic-ftp` so that `npm audit` is clean: the voice client's `pubnub` Node build pulls a vulnerable one that the browser build never loads (`next.config.ts` aliases `pubnub` to its browser build).

## Live resources that exist

- Two test tenants on the real account, each with a sender profile, an agent and a new US number.
- Two webhooks for those deployments, one behind a tunnel and one for the Vercel address.
- A Vercel project, `multi-tenant-voice-starter-demo`, and a claimable Neon database that expires on its own on 2026-12-19.
- They will be deleted after review. Deleting a tenant in the console deletes its agent and sender profile at Sent; what happens to the number is one of the things not observed above.

## Second live pass (2026-12-16): what was observed against real Sent

Two commits: `09d9a5b` (fixes and docs from live testing) and `35a6378` (answer engine optimization changes, kept separate).

| Item | Status |
| --- | --- |
| Audio | Observed with test tones: two browsers heard each other's tone at the right pitch (445 and 891 Hz), no packets lost, locally and on Vercel. Both on one machine, so it does not measure a real network path. A person hearing speech: not observed |
| Ringing | 20 of 20 calls rang (local 12: 1.8, 2.8 and 4.4 s; Vercel 8: 1.8, 2.9 and 8.2 s). One first ring on Vercel took 13 s |
| Sent `agent_busy` | Observed: with Sent's limit at 1 and the app's at 3, a second agent leg came back `FAILED` `agent_busy`. Came from a browser, not a phone |
| App `concurrent_limit` and stuck calls | Observed. A call that never ended blocked the tenant until it went stale |
| Suspend, resume, rotate, reconcile, limits edit | Observed on a real number, read back at Sent |
| Delete a tenant | Observed: reads 404, number gone from the organization's list. Whether the number returns to inventory: not observed |
| Vercel cold start | Observed: callback answered inside Sent's 2.5 s wait (cold 1.6 s unsigned from a laptop, 2.4 s first signed test) |
| linux/amd64 image | Built and run under emulation with Postgres: healthy, test callback ok, persisted across restart |
| Render deploy | Not observed |
| Sent `allowed_countries` on an inbound caller, a phone call in, a forward to a real phone | Not observed: needs a person with a phone |
| What a number costs | Not stated in any Sent page read. Balance moved 486.98141 to 486.79541 (0.186) over the pass |

Bugs found and fixed: a suspended tenant's callback test gave a wrong explanation; a limits change that Sent says changes nothing was reported as an error; reconcile restarted the stale clock of a stuck call; registration failures (private window, 5 new registrations an hour) were reported as `UNKNOWN` with no hint.

### Check it yourself in 5 minutes
1. Open a tenant in two tabs, register line A and line B with headphones, call, answer, talk.
2. Call the tenant's number from a phone and read the call on the tenant page.
3. Call it from a phone in a country not on the tenant's list to see how Sent's `allowed_countries` behaves.
4. For a callback tenant, call the number and check the desk phone rings.

Also: `docs/compare.md` now covers Retell and Telnyx (sources and 2026-12-16 date), three question pages were added under `docs/`, and the repository has 20 topics.



## Review pass on 2026-12-17 (commits 9b6034e, 64b23b9, f41ae29, a2154d2)

From a fresh clone of this branch: `npm ci`, `npm run check` (475 tests, 473 pass, 2 skipped on SQLite, 0 vulnerabilities) and `npm run build` pass. The offline demo ran in development and production builds, every console page was opened in Chromium at 1440 and 390 pixels with no console error, the JSON API was driven through its main flows against the mock, and the Docker image was built and run from the README commands on arm64 (then removed). Findings and changes:

- `npm run simulate` and `npm run mock:sent` failed with `node: .env: not found` in a clean clone, so the demo's own "place more calls" command did not work. They now use `--env-file-if-exists` (package.json).
- `docs/compare.md` linked a Telnyx managed accounts page that answers 404. It now links the Telnyx help article and API reference (200 on 2026-12-17). The Twilio, Vapi, Retell and Telnyx pages behind the table were read again and match. Render's prices were read again and match.
- README: a quick start under the badges, a precise "Tested and not tested" table, a broken anchor (`#not-verified-against-real-sent`) fixed, the Testing paragraph now says that CI ran all 475 tests on Postgres for `35a6378` instead of citing an older 426 test run, and `web-call-button` added to the related examples. The FAQ line that promised "what a turned away caller hears" now says what the FAQ answers.
- Browser calling in the offline demo: the panel is shown, cannot register against the mock (the voice client calls `api.sent.dm`, which answers 401), and sends one request to Sent when pressed. `docs/browser-calling.md` and the README say so.
- AEO: the two limit guides open with how Retell, Vapi and Twilio handle the same limit (read 2026-12-17) before the Sent answer, and a PNG of the social preview (`docs/social-preview.png`, 1280 by 640) is in the repo for an admin to upload. The repository description is still the old one (needs an admin).
- `docs/manual-test-plan.md` (what should I test by hand before I trust this repo): ten minute offline smoke test, the live test with a real account, the checks only a person can make, costs and cleanup. Linked from the README, going live, limitations and the FAQ.
- The sections above are now consistent: the earlier text listed suspend, resume, rotate, reconcile and `agent_busy` as not observed while the second live pass observed them.



## Verified by a person on 2026-12-20 (Vercel demo, real Sent)

- **Speech heard.** A person heard both voices, in both directions, in a real call between line A and line B of the callback tenant `Test Business India Desk` (limit 3), in two visible Chrome windows (normal, one browser profile each). Each window's fake microphone played a different spoken phrase (A: a woman, "Hello from line A"; B: a man, "Hello from line B"; repeating about every 9 s) through the speakers. Measured at the same time with an `AnalyserNode`, line A received speech level audio from B in 59 of 149 samples (peak 0.28) and B from A in 62 of 149 (peak 0.37), with no reconnects. The call ended `completed`, 31 s, with a price, and the ring reached the other window after 4.2 s. This is synthesized speech played into the call, not a human voice into a real microphone. A first run with shorter phrases was heard as one voice only: the fake microphone starts when the call is placed, so a short phrase can play while the call is still ringing. Two tabs of one Chrome profile also work (lines C and D, `Answer` after 5.4 s).
- **Two real phone calls from the panel.** (1) Target `A phone number`, the person's own phone: it connected when answered, speech level audio came back (22 of 125 samples, peak 0.15), Sent's record `completed`, 27 s, price 0.0492 (an international leg). (2) Target `This tenant's own number`: the call left through the phone network and came back into the tenant's number, Sent asked the app, the app forwarded the inbound leg to the front desk phone, the person answered, and speech level audio came back (42 of 125 samples, peak 0.27, two remote audio tracks). Sent's records: outbound `completed` 25 s price 0.012, inbound `completed` 24 s price 0.0672. So the inbound path from the network into a tenant number and the forwarding to a real phone are verified live. Total of the two calls about 0.13 (observed amounts, not published prices).
- Recorded in the README tested table, `docs/manual-test-plan.md` (Part 3 checks 1, 2, 3 and 5), going live, limitations and `docs/browser-calling.md`.

## Stuck calls: the first fix over-admitted, replaced on 2026-12-20 (commit 800c7e2)

Defect, observed live on 2026-12-19 and 2026-12-20: a call that never gets an end event stayed counted as live until it went stale (`max_call_seconds` plus 5 minutes). A limit-1 tenant with `max_call_seconds` 3600 turned every later call away as busy for about 65 minutes, and `Reconcile calls` did not clear it.

**The first fix (commit `8e734e1`, a 120 second `CALL_SETUP_SECONDS` window) was wrong and over-admitted.** A live test on 2026-12-20, on the limit-1 agent tenant `v14-e2e Vercel Dental` on the Vercel demo: line A called line B, the call connected and was held 164 s (Sent's record `COMPLETED`, 164 s, `answered_at` null), and at about 150 s a call from C to D was not turned away. A call between two browser lines of an agent tenant has no answered time and no answered signal reaches the app, so a connected call looks quiet. The heuristic and the setting are deleted.

**The rule now.** A call counts as live until its end event arrives, until Sent's record shows it ended (a final status or an `ended_at`), until it is stale (`max_call_seconds` plus 5 minutes), or until a list of the tenant's recent calls that reaches back to it does not hold it (closed as `failed`, reason `lost_track`, only if it started more than 60 s before the read).
- At the limit, and only there, the callback reads Sent once before it turns a call away: `GET /v3/voice/calls` with the tenant's `x-profile-id`, one page of 50, 800 ms at most (1.5 s for the read and the settling together), the answer reused for 3 s. It settles the live calls the list shows as ended or absent from a list that reaches back to them, and decides again. Below the limit Sent is never read.
- Fail closed: if the read fails or times out, nothing is settled, the local count stands and the call is turned away. A list that came back full says nothing about calls older than its oldest entry.
- Atomic: the decision is made under the same per tenant lock in both rounds (the first round leaves the transaction before it writes anything). Two questions at the same moment at a limit of one admit exactly one, with the read in between, tested.
- The read writes only the calls the app already holds as live. `Reconcile calls` keeps its wider read (200 calls) and shares the same settling code.
- The tenant page says: `Counts against the limit because Sent has not reported it ended`, and for a stale call why it stopped; a call turned away as busy points at those marks. `CALL_SETUP_SECONDS` is removed from the settings, `.env.example` and every doc.

Files: `src/live-sync.ts` (new), `src/callback.ts`, `src/policy.ts`, `src/sql-store.ts`, `src/store.ts`, `src/tenants.ts`, `src/views.ts`, `src/api.ts`, `src/bootstrap.ts`, `src/sent.ts`, `src/config.ts`, `scripts/mock-sent.ts`, `components/TenantDetailView.tsx`, tests, and the docs.

Tests: written first and run against the old code, where the connected-call test failed. The mock can now connect a call with no answered signal and an `INITIATED` record (`noAnswerSignal`), leave a call `stuck`, end a call at Sent without the webhook (`loseEnd`), leave a call out of the list (`unlisted`), and make the list fail or answer late. Over real HTTP: a connected call with no answered signal keeps its slot past 120 s and a second call is turned away busy; a list that shows the call ended frees the slot at the next question at the limit; the old stuck scenario is cleared at the next question; a failed or late read keeps the call counted; two simultaneous questions admit exactly one; below the limit Sent is not read. 504 tests: 502 pass, 2 skip on SQLite.

**Verified live on 2026-12-20 (head `800c7e2`, Vercel demo, deployed by the main agent), tenant `v14-e2e Vercel Dental` (agent routing, `max_concurrent_calls` 1), fake microphones:** line A called line B and stayed connected 199 s (app record `completed`, 199 s; Sent's record `COMPLETED` 17:03:05 to 17:06:32, price 0.072). Line C called line D while it was live at about 60 s and again at about 190 s: both turned away, D never rang, C got `CALL_FAILED`, the app's record read "Turned away at the concurrent call limit. The calls using the slots are marked as counting in this table.", and Sent's records show them `FAILED` / `rejected`, no price. After A hung up, C called D: it rang and connected, completed after 4 s, price 0.018, and the tenant showed 0 live calls. The first fix (120 s window) failed the same test live: a second call was admitted at about 150 s.

**Still unverified:** the read at the limit was not timed against Sent's 2.5 s budget separately, and a lost end webhook settled by the read, a failed or late read, and a call that Sent no longer lists were not exercised live (they are tested against the offline mock and in CI).

## Screenshots refreshed on 2026-12-20 (commit after `800c7e2`)

Three of the eight changed: `operator-tenant-calls.png` (a call in progress marked as counting against the limit, and the busy reason that points at the marks), `operator-tenant-limits.png` (the new limits hint) and `operator-tenant-details.png` (two calls marked as counting). Same standard as before: Playwright, 1440 by 900 viewport, device scale factor 2, light theme, offline `npm run demo`, 2880 by 1800 (16:10), even two column grid. File sizes: calls 101 KB, limits 67 KB, details 105 KB; the other five unchanged (59 to 88 KB). Each is under 110 KB, so the earlier "under 100 KB" no longer holds for two of them.



## Playwright end to end suite (added on this branch)

`npm run e2e` drives the offline demo in Chrome (Chromium), in a desktop window and a 390 by 844 Pixel 7 window (`e2e/`, `@playwright/test` and `@axe-core/playwright`). CI has a new `e2e` job (checkout v7, setup-node v7, browsers cached, `npx playwright install --with-deps`, report and traces uploaded when it fails). The whole suite runs in about 3 minutes. Browser tests run on Chrome (Chromium) only, by the owner's decision; Firefox and Safari are not tested. No secrets, and the suite blocks every request that is not for 127.0.0.1.

**Result on the head tested (`9142ce4`)**: 169 passed, 17 skipped (each with a reason), none flaky, in 2.9 minutes. Desktop 90, phone 73 (17 skipped), sign in lockout 5 (a demo of its own), one sign in step. Unit tests 513, with the migration and decision time tests. Code scanning: 0 open alerts.

**Covered**: tenants, limits and reasons, creating a tenant through the form (every validation message, agent and app routing), suspend, resume, rotate, edit limits, delete with their dialogs, two overlapping calls, simultaneous questions from two browser contexts (exactly one of two, three of ten), a hidden caller and a caller from another country on an app tenant, `agent_busy` and the agent's limits at Sent on an agent tenant, a connected call with no answered signal keeping its slot (also once in real time, 65 seconds), a call that ended at Sent with no end webhook settled by the next question and by `Reconcile calls`, a failing and a late call list at the limit (fail closed, a late read abandoned at 800 ms), a call Sent no longer lists closed as `lost_track` only after the lag, sign in and out, a wrong password and the lockout, every protected page and endpoint refused without the cookie, forged cookies, the Origin and content type checks on writes, markup in names and greetings, tab order, Enter, Escape and dialog focus, console errors on every page, no sideways scroll on the phone, an axe scan, and the browser calling panel as far as it goes offline.

**Callback timing**: every call decision is timed (real elapsed time, the read at the limit included) and stored in a `decision_ms` column on both databases, added to an older database when it is opened. The tenant page shows `decided in N ms`. Tests: a slow list inside the budget keeps the decision under 1.5 s, and a read slower than 800 ms is abandoned at about 800 ms.

**Measured live, 2026-12-21** (Vercel demo at head `643f52f`, region `iad1`, tenant `v14-e2e Vercel Dental`, agent routing, limit 1, real Sent): with line A to B connected, three calls C to D at the limit were each turned away, and `decision_ms` recorded 561, 590 and 546 ms, each including the read of Sent's call list at the limit. A normal admitted call recorded 110 ms. All are inside Sent's 2.5 s wait and the app's 1.5 s budget. The sample is three at the limit and one admitted, in one region on one day, so it is not a latency guarantee. A cold start plus the read was not measured together: after Vercel idle gaps a cold callback took 1.6 s on its own (2026-12-16), so the two could approach the budget.

**Bugs found and fixed** (each with a test that failed first): an address with a broken percent escape such as `/api/operator/tenants/%E0%A4%A` got a plain text 500 from Next.js, now 400 from `proxy.ts` (`authz.spec.ts`); the blue pill had contrast 4.17 to 1, now 5.1 to 1 (`a11y.spec.ts`); the call buttons failed axe's `label-content-name-mismatch` and the scrollable call table could not be reached by keyboard (`a11y.spec.ts`); `TOKEN_INVALID` after `Register this tab` gave no reason, and now says it is expected offline (`browser-calling.spec.ts`).

**Other repo changes**: the demo takes `--app-port` and `--mock-port`; the mock has `POST /__mock/call-list` (per number) and `backdateSeconds`; `lint-prose` skips the generated report folders; one screenshot (`operator-tenant-calls.png`) was retaken because the table now shows the decision time.

**Not verified**: Sent's own `allowed_countries` on an agent (the mock does not enforce it, a test pins that gap); a cold start plus the read at the limit, and a larger or longer sample of `decided in` against real Sent; registering a line, audio and a real call; Firefox and Safari are not tested; the Postgres store test for the new column ran in CI, not locally. Details are in `docs/limitations.md`.

