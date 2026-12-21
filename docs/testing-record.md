# Testing record

The full dated record of what was run, when, with what result. The short version is in the [README](../README.md#tested), and what is not tested is in [limitations](limitations.md#known-limits).

## What was run and what it proved

| Area | Status | Evidence |
| --- | --- | --- |
| Automated suite, 513 tests | Passes: 510 pass and 3 skip on SQLite (the Postgres only tests). CI runs the same suite on SQLite and on Postgres 17 for every push, and all 513 pass on Postgres | `npm test`, lint, prose lint and typecheck run on 2026-12-21 at `771b182`, and the CI job `build` on that commit |
| Browser suite, Playwright, 186 tests on Chrome (Chromium) | Passes in CI on Linux: 169 passed, 17 skipped, none flaky, in 2.9 minutes. Every page, flow and failure path of the offline demo, with the mock of Sent made to lose an end webhook, hold a call with no answered signal, drop a call from its list and fail or delay its call list. The automated suite runs in Chrome only, by the owner's decision, so Firefox and Safari are not part of it | CI job `e2e` on `771b182` (2026-12-21), [Browser tests](#browser-tests) |
| Offline demo and operator console | Ran. Every console page was opened in Chromium at 1440 and 390 pixels wide, on a development and a production build, with no console error (the development build logs one font preload warning). The JSON API was driven through create, change limits, suspend, resume, test callback, reconcile, rotate, token and delete against the mock | 2026-12-17, offline mock only |
| Docker image | Built from a fresh clone and ran on arm64: `/healthz`, sign in, Platform setup and `/sw.js` answered, and the SQLite file was created on the volume. Not run: an amd64 image on Render | 2026-12-17, and the longer run of 2026-12-16 in [going live](going-live.md#docker) |
| Real Sent API | Checked by hand on a test account: profile, agent, limits, webhook, signed callback test, a tenant with a new number, suspend, resume, rotate, reconcile, delete | 2026-12-15 and 2026-12-16, listed in [limitations](limitations.md#what-was-checked-against-real-sent) |
| Browser calling | Checked on a real account, locally and on Vercel, with a fake microphone: registration, a call turned away for its country, a call between two lines with a price, a call turned away at the limit, test tones in both directions. Two tabs of one browser profile also work | 2026-12-16 and 2026-12-20, [Calling from the browser](browser-calling.md#what-was-observed) |
| Vercel | A throwaway deployment with Neon ran the whole path. The Vercel button was never clicked | 2026-12-16, [going live](going-live.md#vercel) |
| Concurrent call count | Verified live on 2026-12-20 (head `800c7e2`, Vercel demo, a limit 1 agent tenant, fake microphones): a call between two lines held for 199 s kept its slot, and a second call at about 60 s and another at about 190 s were turned away at the limit, then a call after the hang up connected. The first fix, a 120 second window, failed the same test live (a second call was admitted at about 150 s) and was removed. Not exercised live: a lost end webhook settled by the read at the limit, and a read that fails. Timed live on 2026-12-21 on the Vercel demo running head `643f52f` (region as deployed, `iad1`), tenant `v14-e2e Vercel Dental` (agent routing, limit 1) against real Sent: with line A calling line B, three calls from C to D at the limit were each turned away, and the call detail `decision_ms` recorded 561 ms, 590 ms and 546 ms, each including the read of Sent's call list at the limit. A normal admitted call recorded 110 ms. All are well inside Sent's 2.5 s wait and inside the app's 1.5 s budget. The sample is three calls at the limit and one admitted call, in one region on one day: it is not a latency guarantee. A cold start plus the read was not measured together, and after Vercel idle gaps a cold callback took 1.6 s on its own (2026-12-16), so the two could approach the budget. | 2026-12-20 and 2026-12-21, [limitations](limitations.md#what-was-checked-against-real-sent), [which calls count as live](features.md#which-calls-count-as-live) |
| Render | Not deployed. The blueprint passes Render's schema and a test | [going live](going-live.md#render) |
| A person hears speech in a call | Verified by a person on 2026-12-20, with a fake microphone: in a real call through real Sent on the Vercel demo, between line A and line B in two Chrome windows, the person heard both synthesized voices in both directions, and the call completed with a price. What was heard is speech played into the call by a fake microphone, not a human voice into a real microphone | 2026-12-20, [Calling from the browser](browser-calling.md#what-a-person-heard) |
| Phone calls from the browser panel | Verified by a person on 2026-12-20 on the Vercel demo: two real phone calls rung from the panel were answered. One went to the person's own phone, with speech level audio coming back. The other went to the tenant's own number, came back into it through the phone network, and the app forwarded it to the front desk phone, which the person answered. Sent's records show `completed` calls with prices (observed amounts: 0.0492, 0.012 and 0.0672, about 0.13 in all). The caller seen on the inbound leg was the tenant's own US number | 2026-12-20, [Calling from the browser](browser-calling.md#two-real-phone-calls-from-the-panel) |
| A real microphone, a call from a separate handset, Sent's `allowed_countries` on a caller from another country, what a turned away caller hears, what a number costs | Not verified | [manual test plan](manual-test-plan.md) |
| Browser walkthroughs a person would do by hand | Run with Playwright in Chrome, not by a person: against the offline demo (the suite above, headless in CI, in a visible slowed window with `npm run e2e:headed`) and, where recorded, against real Sent (2026-12-15 and 2026-12-16 scripted, 2026-12-20 two visible Chrome windows driven by a script while the owner listened and answered two phone calls). Country rule on real Sent: a browser call dialing a number outside the tenant's countries was rejected by the callback and recorded by Sent as `FAILED` with `rejected`, with the reason shown in the console | The dated rows above and [limitations](limitations.md#known-limits) |
| Voice agent runtime, model calls | Not part of this repository, and no model was called | [limitations](limitations.md#what-the-app-leaves-out) |

What each row relies on is in [limitations](limitations.md) and [going live](going-live.md#what-was-checked). What is still open, and how to close each item, is in [open items](limitations.md#known-limits). The long form record of the live sessions, with dates, is in [notes from the pull request](pr-notes.md).

## How the test commands work

### Testing

```bash
npm test
```

`npm test` runs `tsx --test --test-concurrency=1 tests/*.test.ts` against an in-memory SQLite database. It uses a fake Sent client, a stub of the Sent SDK that records every parameter, and the offline mock over real HTTP, so it never calls the Sent API. On 2026-12-20 the runner reported 504 tests: 502 passed and 2 skipped on SQLite (the two Postgres only tests). CI runs the same suite on Postgres 17, where nothing is skipped. The schema lock test needs no database. The runs against a real Sent account on 2026-12-15, 2026-12-16 and 2026-12-20 were made by hand through the app, not by the suite, and are recorded in [limitations](limitations.md#what-was-checked-against-real-sent). Set `TEST_DATABASE_URL` to run the suite against the Postgres store. The Postgres tests empty the tables of that database, so use a throwaway one:

```bash
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/platform_test npm test
```

`npm run check` adds the typecheck for the app, the scripts, the tests and the browser suite, Biome, the prose check and `npm audit`. CI runs the suite on SQLite and on Postgres, builds the app, and runs the browser suite in its own job.

### Browser tests

```bash
npx playwright install      # once
npm run e2e                 # builds the app, then runs every project headless
npm run e2e:headed          # Chromium in a window, each step slowed down so you can watch
npm run demo:gif            # records docs/demo.gif from the offline demo (needs ffmpeg)
```

`e2e/` holds a Playwright suite that drives the offline demo in Chrome (Chromium): a desktop window and a 390 by 844 phone window (Pixel 7 emulation). Browser tests run on Chrome only, by the owner's decision. Firefox and Safari are not tested. Each run starts two demos on fixed ports (3100 with the mock on 4110, and 3200 with 4210 for the sign in lockout, which locks every sign in of an app for five minutes) with empty temporary databases, and stops them afterwards. The suite blocks every request that is not for 127.0.0.1, so nothing reaches Sent. Every test makes its own tenant and deletes it.

It covers the whole console and the failure paths of the call count, and asserts what the tenant page shows, not that a page loads:

- Tenants, usage, limits and the reasons a call was turned away (busy, country, hidden caller, the agent's own `agent_busy`), creating a tenant through the form with every validation message, Suspend, Resume, Rotate, Test the callback, Save limits and Delete with their confirm dialogs, and a tenant created while the page is open.
- The mock of Sent made to misbehave, read on the tenant page: a connected call with no answered signal that keeps its slot past the 60 second lag (once in real time, 65 seconds), a call that ended at Sent with no end webhook that the next question at the limit settles, a failing and a late list of calls at the limit (the second call is turned away, the first still counts, and a late read is abandoned at 800 ms), a call that Sent no longer lists closed as `lost_track` only after the lag, `Reconcile calls`, and simultaneous questions admitted exactly up to the limit from two browser contexts.
- The callback timing: every call this app decides shows `decided in N ms` on the tenant page and in the API as `decisionMs`.
- Sign in and out, a wrong password, the lockout, an unauthenticated browser and API request to every protected page and endpoint, forged cookies, the `Origin` and content type checks on writes, markup in names and greetings, tab order, Enter, Escape and dialog focus, console errors on every page, a layout that does not scroll sideways on the phone, and an axe scan that fails on a serious or critical violation.
- The browser calling panel as far as it goes offline: the notes, the target hint, the line name locked while registering, the blocked notification sentence, and the expected `TOKEN_INVALID` with its explanation.

CI runs both projects in its own `e2e` job and keeps the report and traces of a failed run for 14 days.  The suite does not replace the live checks: registering a line, audio, a ringing phone and what Sent really does are in the [manual test plan](manual-test-plan.md) and [limitations](limitations.md#what-the-offline-browser-suite-covers-and-what-it-cannot).

The tests cover the signature check (including a published Standard Webhooks vector), `max_concurrent_calls` and `allowed_countries` decisions with a race of simultaneous calls, idempotent and out of order event handling, tenant isolation, the exact request fields sent to Sent, the limit push order, the callback and webhook over real HTTP against the mock, and the offline demo. What was run, and what was not, is in the tables above, [going live](going-live.md#what-was-checked) and [limitations](limitations.md#what-was-checked-against-real-sent).

## Earlier summary of the live checks

Checked against real Sent on 2026-12-15 and 2026-12-16, with a test account: profile, agent, limit and webhook requests, a tenant created with a new number (Auto Charge on) and read back at Sent, Sent's signed test question passing the app's signature check, the signed `call.*` webhook deliveries of real calls, and the shape of real call records. Browser calls showed the callback decision, the concurrent call limit, Sent's own `agent_busy` and the tenant's call webhooks at work, and two browsers measured test tones crossing the call in both directions. On 2026-12-20 a person heard synthesized speech in both directions in a call between two browser lines. Suspend, resume, rotate, reconcile, a limits change and delete were run on a real number. Not checked: a call from a phone, a real microphone, Sent's `allowed_countries` on a caller from another country, what a number costs, and a Render deploy. [Limitations](limitations.md#what-was-checked-against-real-sent) lists each check and what is still open.
