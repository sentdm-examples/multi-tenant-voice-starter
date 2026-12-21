<p align="center">
  <img src="docs/banner.svg" alt="Multi-tenant voice starter: one number, voice agent and set of call limits for each customer on Sent" width="100%">
</p>

<p align="center">
  <img src="docs/demo.gif" alt="A 30 second recording of the offline demo: the operator signs in, creates a tenant, one simulated call is admitted, a second call at the limit is turned away with its reason, then the tenant is suspended and resumed and its secret rotated" width="800">
</p>

# Multi-tenant Voice Starter

**An open source example of a multi-tenant voice platform for SaaS and agency builders, on [Sent](https://sent.dm), in TypeScript and Next.js.** Each customer (tenant) gets its own Sent sender profile, its own voice agent (or your own callback code) bound to its own phone number with `agent_id`, and its own call limits: `max_concurrent_calls`, `allowed_countries` and `max_call_seconds`. A signed voice callback and idempotent call webhooks enforce the limits and keep each customer's live call count true. An operator console onboards customers and shows their calls and the calls turned away. It runs offline with `npm run demo`, on Postgres or SQLite, and on Vercel.

<p>
  <a href="https://github.com/sentdm-examples/multi-tenant-voice-starter/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/sentdm-examples/multi-tenant-voice-starter/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Node 22" src="https://img.shields.io/badge/node-22-339933?logo=node.js&logoColor=white">
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white">
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-000000?logo=next.js&logoColor=white">
  <img alt="SQLite or Postgres" src="https://img.shields.io/badge/SQLite%20%7C%20Postgres-database-336791?logo=postgresql&logoColor=white">
  <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-green.svg">
</p>

**Try it offline, with no account, no key and no phone call:**

```bash
git clone https://github.com/sentdm-examples/multi-tenant-voice-starter.git
cd multi-tenant-voice-starter && npm install && npm run demo
```

The demo starts an offline stand in for Sent, creates three fictional tenants and decides nine simulated calls, then prints the operator console address and password. [Tested and not tested](#tested-and-not-tested) says what was run against real Sent and what only a person with a phone can check, and the [manual test plan](docs/manual-test-plan.md) is the list to run before you trust it.

**Who it is for.** You are building a product that runs phone calls or voice agents for many small businesses, such as an AI receptionist per dental practice, a call line per gym, or a voice agent per agency client, and each customer needs its own number, its own concurrent call limit, its own country list and its own call history. If you have built this with Twilio subaccounts, Vapi, Retell or Telnyx, [compare](docs/compare.md) lists what each platform documents for per customer limits, with sources and dates. This example is the voice sibling of [multi-tenant-messaging-starter](https://github.com/sentdm-examples/multi-tenant-messaging-starter), which does the same for texts. It has no voice agent runtime and no customer portal; [limitations](docs/limitations.md) says what was and was not run against real Sent.

Looking for: a multi-tenant voice agent platform starter, one phone number and agent per customer, per customer concurrent call limits, per tenant country restrictions, a Sent voice callback handler with signature verification, idempotent call webhooks. Start with [How do I give each customer their own voice agent and phone number?](docs/how-do-i-give-each-customer-their-own-voice-agent-and-number.md), [How do I limit concurrent calls per customer?](docs/how-do-i-limit-concurrent-calls-per-customer.md) and [How do I restrict calling countries per tenant?](docs/how-do-i-restrict-calling-countries-per-tenant.md) Then [How do I verify a signed voice callback in Node?](docs/how-do-i-verify-a-signed-voice-callback-in-node.md), [How do I handle duplicate call webhooks?](docs/how-do-i-handle-duplicate-call-webhooks.md) and [How do I place a call from the browser as a customer's number?](docs/how-do-i-place-a-call-from-the-browser-as-a-customers-number.md)

Key Sent integration files:

- [`src/sent.ts`](src/sent.ts) is the only code that calls the Sent SDK. `OrganizationApi` creates and deletes sender profiles and registers the call webhook. `ProfileApi` creates agents, turns calls on for numbers and reads calls, and always sets `x-profile-id`.
- [`src/tenants.ts`](src/tenants.ts) creates a tenant in three resumable steps (profile, agent, number), pushes limit changes to the agent before saving them, suspends, deletes and reconciles.
- [`src/callback.ts`](src/callback.ts) answers the signed `call.request` question of each call: signature, country list, concurrent call count, then `connectToNumber` or `reject`.
- [`src/webhook.ts`](src/webhook.ts) verifies, attributes (by `payload.account_id` and the number), deduplicates and applies the `call.*` events.
- [`src/policy.ts`](src/policy.ts) is the pure decision: suspended, country, concurrency.
- [`src/signature.ts`](src/signature.ts) verifies Standard Webhooks and callback signatures over the raw bytes.
- [`src/sql-store.ts`](src/sql-store.ts) holds the atomic admission under a per tenant lock and the idempotent event application, for SQLite and Postgres.

More detail is in [architecture](docs/architecture.md), [features](docs/features.md), [security](docs/security.md), [going live](docs/going-live.md), [limitations](docs/limitations.md) and the [FAQ](docs/faq.md).

## Demo

```bash
git clone https://github.com/sentdm-examples/multi-tenant-voice-starter.git
cd multi-tenant-voice-starter
npm install
npm run demo
```

Requires Node.js 22.13 or later. `npm run demo` needs no account, no key and no `.env` file, places no call and sends nothing to Sent. It starts an offline stand in for Sent, starts the app with a temporary database, creates three fictional tenants through the app's own API and places nine simulated calls. This is the output of a run on 2026-12-17, shortened (a run on 2026-12-15 printed the same lines):

```text
  Operator console   http://127.0.0.1:3000/operator
    password         operator-demo-passphrase

  Tenants
    Maple Street Dental  +12125550100   agent     max 2 calls at once, US, CA
    Lakeside Fitness     +13125550101   this app  max 1 call at once, US
    Harbor Realty        +16175550102   this app  max 3 calls at once, US, GB

  Simulated calls, and how each one was decided
    Maple Street Dental  caller in New York (US): taken by the agent
    Maple Street Dental  caller in Toronto (CA): taken by the agent
    Maple Street Dental  third caller at the limit of 2 (US): turned away by Sent, agent_busy
    Lakeside Fitness     member in Chicago (US): answered by this app and rung through to the desk
    Lakeside Fitness     second caller at the limit of 1 (US): turned away by this app, busy (limit reached)
    Lakeside Fitness     caller in London, not in the list (GB): turned away by this app, declined
    Harbor Realty        buyer in London (GB): answered by this app and rung through to the desk
    Harbor Realty        caller in Paris, not in the list (FR): turned away by this app, declined
    Harbor Realty        caller who hides the number: turned away by this app, declined
```

Open the operator console to see each tenant's limits, its live calls and the reason for each call that did not connect. The Harbor Realty buyer's webhooks are delivered twice, and the call is still counted once. Ctrl+C stops the demo and deletes the temporary files.

The mock plays two parts. It answers the Sent API routes the app calls, and it plays the voice gateway: it asks the app with a signed question, or hands the call to the agent, and it posts signed `call.*` webhooks. In the demo the agent's limit is enforced by the mock, the way Sent's docs describe it, and the other two tenants' limits are enforced by this app. `npm run simulate -- call <number> --peer +442079460123 --count 5` places more calls. [Where the mock differs from real Sent](docs/features.md#where-the-mock-differs-from-real-sent) lists the gaps. The most important one: it does not enforce an agent's `allowed_countries`, because Sent's docs do not say which party is matched on an inbound call.

The app runs in development mode, so a page compiles the first time it opens. If port 3000 or 4010 is taken, the demo takes the next free port. `npm run demo:production` builds first and runs the demo on the production build, `npm run demo -- --production` uses an existing build, and `npm run demo -- --verbose` shows the output of the app and the mock.

### Real setup

```bash
npm install
export SENT_DM_API_KEY=your_organization_key   # or leave it out and edit .env afterwards
npm run init -- --public-url https://your-public-url
npm run dev
```

`npm run init` writes `.env` with generated secrets and sandbox mode on. It refuses to overwrite an existing `.env` (use `-- --force`) and never prints secrets, so read the generated operator password from `.env`. Open `/operator/setup`, then register the webhook:

```bash
npm run setup:webhook -- https://your-public-url --write-env
```

[Going live](docs/going-live.md) has the six steps from configuration to a first call on a real number.

## Tested and not tested

| Area | Status | Evidence |
| --- | --- | --- |
| Automated suite, 513 tests | Passes: 510 pass and 3 skip on SQLite (the Postgres only tests). CI runs the same suite on SQLite and on Postgres 17 for every push, and all 513 pass on Postgres | `npm test`, lint, prose lint and typecheck run on 2026-12-21 at `771b182`, and the CI job `build` on that commit |
| Browser suite, Playwright, 186 tests on Chrome (Chromium) | Passes in CI on Linux: 169 passed, 17 skipped, none flaky, in 2.9 minutes. Every page, flow and failure path of the offline demo, with the mock of Sent made to lose an end webhook, hold a call with no answered signal, drop a call from its list and fail or delay its call list. The automated suite runs in Chrome only, by the owner's decision, so Firefox and Safari are not part of it | CI job `e2e` on `771b182` (2026-12-21), [Browser tests](#browser-tests) |
| Offline demo and operator console | Ran. Every console page was opened in Chromium at 1440 and 390 pixels wide, on a development and a production build, with no console error (the development build logs one font preload warning). The JSON API was driven through create, change limits, suspend, resume, test callback, reconcile, rotate, token and delete against the mock | 2026-12-17, offline mock only |
| Docker image | Built from a fresh clone and ran on arm64: `/healthz`, sign in, Platform setup and `/sw.js` answered, and the SQLite file was created on the volume. Not run: an amd64 image on Render | 2026-12-17, and the longer run of 2026-12-16 in [going live](docs/going-live.md#docker) |
| Real Sent API | Checked by hand on a test account: profile, agent, limits, webhook, signed callback test, a tenant with a new number, suspend, resume, rotate, reconcile, delete | 2026-12-15 and 2026-12-16, listed in [limitations](docs/limitations.md#what-was-checked-against-real-sent) |
| Browser calling | Checked on a real account, locally and on Vercel, with a fake microphone: registration, a call turned away for its country, a call between two lines with a price, a call turned away at the limit, test tones in both directions. Two tabs of one browser profile also work | 2026-12-16 and 2026-12-20, [Calling from the browser](docs/browser-calling.md#what-was-observed) |
| Vercel | A throwaway deployment with Neon ran the whole path. The Vercel button was never clicked | 2026-12-16, [going live](docs/going-live.md#vercel) |
| Concurrent call count | Verified live on 2026-12-20 (head `800c7e2`, Vercel demo, a limit 1 agent tenant, fake microphones): a call between two lines held for 199 s kept its slot, and a second call at about 60 s and another at about 190 s were turned away at the limit, then a call after the hang up connected. The first fix, a 120 second window, failed the same test live (a second call was admitted at about 150 s) and was removed. Not exercised live: a lost end webhook settled by the read at the limit, and a read that fails. Timed live on 2026-12-21 on the Vercel demo running head `643f52f` (region as deployed, `iad1`), tenant `v14-e2e Vercel Dental` (agent routing, limit 1) against real Sent: with line A calling line B, three calls from C to D at the limit were each turned away, and the call detail `decision_ms` recorded 561 ms, 590 ms and 546 ms, each including the read of Sent's call list at the limit. A normal admitted call recorded 110 ms. All are well inside Sent's 2.5 s wait and inside the app's 1.5 s budget. The sample is three calls at the limit and one admitted call, in one region on one day: it is not a latency guarantee. A cold start plus the read was not measured together, and after Vercel idle gaps a cold callback took 1.6 s on its own (2026-12-16), so the two could approach the budget. | 2026-12-20 and 2026-12-21, [limitations](docs/limitations.md#what-was-checked-against-real-sent), [which calls count as live](docs/features.md#which-calls-count-as-live) |
| Render | Not deployed. The blueprint passes Render's schema and a test | [going live](docs/going-live.md#render) |
| A person hears speech in a call | Verified by a person on 2026-12-20, with a fake microphone: in a real call through real Sent on the Vercel demo, between line A and line B in two Chrome windows, the person heard both synthesized voices in both directions, and the call completed with a price. What was heard is speech played into the call by a fake microphone, not a human voice into a real microphone | 2026-12-20, [Calling from the browser](docs/browser-calling.md#what-a-person-heard) |
| Phone calls from the browser panel | Verified by a person on 2026-12-20 on the Vercel demo: two real phone calls rung from the panel were answered. One went to the person's own phone, with speech level audio coming back. The other went to the tenant's own number, came back into it through the phone network, and the app forwarded it to the front desk phone, which the person answered. Sent's records show `completed` calls with prices (observed amounts: 0.0492, 0.012 and 0.0672, about 0.13 in all). The caller seen on the inbound leg was the tenant's own US number | 2026-12-20, [Calling from the browser](docs/browser-calling.md#two-real-phone-calls-from-the-panel) |
| A real microphone, a call from a separate handset, Sent's `allowed_countries` on a caller from another country, what a turned away caller hears, what a number costs | Not verified | [manual test plan](docs/manual-test-plan.md) |
| Browser walkthroughs a person would do by hand | Run with Playwright in Chrome, not by a person: against the offline demo (the suite above, headless in CI, in a visible slowed window with `npm run e2e:headed`) and, where recorded, against real Sent (2026-12-15 and 2026-12-16 scripted, 2026-12-20 two visible Chrome windows driven by a script while the owner listened and answered two phone calls). Country rule on real Sent: a browser call dialing a number outside the tenant's countries was rejected by the callback and recorded by Sent as `FAILED` with `rejected`, with the reason shown in the console | The dated rows above and [limitations](docs/limitations.md#open-items) |
| Voice agent runtime, model calls | Not part of this repository, and no model was called | [limitations](docs/limitations.md#what-the-app-leaves-out) |

What each row relies on is in [limitations](docs/limitations.md) and [going live](docs/going-live.md#what-was-checked). What is still open, and how to close each item, is in [open items](docs/limitations.md#open-items). The long form record of the live sessions, with dates, is in [notes from the pull request](docs/pr-notes.md).

## Calling from the browser

No phone? The tenant page has a `Call from the browser` panel that places a real call as the tenant's number from the operator's browser, with the voice client of Sent (`@sentdm/voice-client`). The server mints a short lived token for the signed in operator and the tenant's number, so the call is asked about on the tenant's callback and decided by the same limits. Two tabs can call each other, a call to a country outside the list is turned away, and a second call over the limit is turned away as busy. It needs `https://` or `http://localhost`.

Checked on 2026-12-16 against the real account, locally and on Vercel, with headless Chromium and a fake microphone: registration, a call turned away for its country, a call between two lines that completed with a price, and a call turned away at the concurrent call limit, each with its record at Sent and on the tenant page. On 2026-12-20 a person listened to a call between two lines in two visible Chrome windows on the Vercel demo and heard both voices, in both directions. The voices were synthesized speech played by each window's fake microphone, so a real microphone and calls to phones are not verified. [Calling from the browser](docs/browser-calling.md) has what each dial exercises, what it costs and the click by click steps.

In `npm run demo` the panel is on the page, but it cannot register: the voice client talks to Sent's own servers, which the offline mock does not stand in for. On 2026-12-17 `Register this tab` against the demo ended with `TOKEN_INVALID`, after the client's token exchange request to `api.sent.dm` answered `401`. That one request leaves the machine when you press the button. Use the panel with a real account.

## Deploy

<p>
  <a href="https://render.com/deploy?repo=https://github.com/sentdm-examples/multi-tenant-voice-starter"><img src="https://render.com/images/deploy-to-render-button.svg" alt="Deploy to Render"></a>
  <a href="https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fsentdm-examples%2Fmulti-tenant-voice-starter&env=SENT_DM_API_KEY%2COPERATOR_PASSWORD%2CSESSION_SECRET%2CSECRETS_KEY%2CSENT_SANDBOX&envDescription=The%20Sent%20organization%20key%2C%20an%20operator%20password%20of%2012%20or%20more%20characters%2C%20two%20random%20secrets%20of%2032%20or%20more%20characters%20%28openssl%20rand%20-base64%2048%29%20and%20true%20or%20false%20for%20sandbox%20mode.%20SECRETS_KEY%20must%20stay%20with%20the%20database.&envLink=https%3A%2F%2Fgithub.com%2Fsentdm-examples%2Fmulti-tenant-voice-starter%2Fblob%2Fmain%2Fdocs%2Fgoing-live.md%23vercel&project-name=multi-tenant-voice-starter&repository-name=multi-tenant-voice-starter&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%7D%5D"><img src="https://vercel.com/button" alt="Deploy with Vercel"></a>
</p>

**`SENT_SANDBOX` is `true` in the Render blueprint, so a first deploy creates nothing at Sent. On Vercel the button asks you to choose it, because the app default is `false`. A new voice number also needs Auto Charge turned on in your Sent account: without it every request for a number answers `403 BUSINESS_034`, and a tenant that fails that way keeps its profile and agent and can be retried.**

- Render gives you an always on Docker service and a managed Postgres database, about 13 US dollars a month at the prices on Render's pricing page on 2026-12-16: 7 for the `0.5c-512mb` web service, 6 for the `0.1c-256mb` database, and 0.30 per GB a month for its storage. It is not a free tier. A free web service sleeps after 15 minutes without traffic and Sent waits 2.5 seconds for the answer to a call, and a free database expires after 30 days. [`render.yaml`](render.yaml) is the blueprint.
- Vercel gives you the app as functions, with a Neon Postgres database added through the Vercel integration. What it costs depends on your Vercel and Neon plans, which were not checked. [`vercel.json`](vercel.json) holds the region.
- Docker runs anywhere: one container, with Postgres or a volume for SQLite.

The buttons clone this repository, so they work once this code is on the default branch. **Not observed:** nobody has clicked either button, and a Render deploy was never seen. The blueprint passes Render's published schema with 0 errors and its plans match Render's blueprint docs of 2026-12-16, and the Vercel settings were checked with a real throwaway deploy (see [Vercel](#vercel)).

### The webhook comes second

Sent shows a webhook's signing secret once, when the webhook is created, and the webhook needs the public address, which a host gives you only after the first deploy. So every host takes two steps:

1. Deploy. The operator console works, but `POST /webhooks/sent` answers `503` until the secret is set.
2. From a machine that has the key, register the webhook for the address and save the secret: `npm run setup:webhook -- https://your-address --write-env`. Then put `SENT_DM_WEBHOOK_SECRET` from the printed output, or from `.env`, into the host and redeploy. On Render the variable is already in the blueprint, so replace its placeholder.

Open `/operator/setup`: all four items should read done. Then create a tenant. [Going live](docs/going-live.md#5-deploy) has each host in full.

### Render

The button reads [`render.yaml`](render.yaml): a Docker web service on the `0.5c-512mb` plan with the health check `/healthz`, and a `0.1c-256mb` Postgres database that only the service can reach, over Render's private network. `DATABASE_URL` comes from the database. `SESSION_SECRET` and `SECRETS_KEY` are generated. `SECRETS_KEY` seals the callback secret of every number in the database, so keep it with the database: a database restored with another key cannot answer calls until each number's secret is rotated. Render asks for `SENT_DM_API_KEY`, `OPERATOR_PASSWORD` and `SENT_DM_WEBHOOK_SECRET`, and the last one does not exist yet, so enter a placeholder such as `pending` and replace it in step 2 above. `PUBLIC_BASE_URL` is not asked for: the app reads Render's `RENDER_EXTERNAL_URL`, and you set `PUBLIC_BASE_URL` only for a custom domain. No disk is needed with Postgres.

### Docker

```bash
docker build -t multi-tenant-voice-starter .
docker run -p 3000:3000 --env-file .env -v voice-data:/app/data multi-tenant-voice-starter
```

`--env-file` reads the variables from `.env` without quotes (`npm run init` writes one). The volume keeps the SQLite file in `/app/data`. Leave it out and set `DATABASE_URL` to use Postgres, which is required for more than one instance. The image runs as the `node` user, makes everything under `/app` readable even when the checkout has files that only their owner can read, and checks `/healthz` every 30 seconds. Sent has to reach the app on a public https address, so set `PUBLIC_BASE_URL` to it.

Checked on 2026-12-16 on an arm64 machine, against the offline mock of Sent: an image built from a checkout with 600 file modes served `/operator`, `/sw.js` and the font, a tenant was created and its callback test answered `ok`, simulated calls were decided and their webhooks applied, the process ran as `node` (uid 1000), and a restart kept the tenant, with Postgres 17 in a second container and with a volume for SQLite. The first build from the 600 mode copy left `public/` (the font and `sw.js`) readable by root only, so the `node` user could not have served it. That is why the Dockerfile has the `chmod`. Not run: an amd64 image, which is what Render builds.

### Vercel

The app runs on Vercel as functions with a Postgres database. The button adds a Neon database through the Vercel integration, which sets `POSTGRES_URL` (the app reads `DATABASE_URL` first and `POSTGRES_URL` next), and asks for `SENT_DM_API_KEY`, `OPERATOR_PASSWORD`, `SESSION_SECRET`, `SECRETS_KEY` and `SENT_SANDBOX`. `SENT_DM_WEBHOOK_SECRET` comes in the second step. [`vercel.json`](vercel.json) holds the `iad1` region, and [`.vercelignore`](.vercelignore) keeps `.env` out of an upload. There is no `framework` key on purpose: with `render.yaml` in the repository, Vercel's CLI reads the file as a set of services, and on 2026-12-16 a deploy with `"framework": "nextjs"` failed with ``The top-level property `framework` cannot be used with `services` ``, while the same tree without the key deployed and answered `/healthz` and `/sw.js`. Next.js is detected without it.

On 2026-12-16 the app was deployed to a Vercel project with a throwaway Neon database, registered a webhook for the production address, created a tenant with a real number, passed `Test the callback`, and took browser calls. Use the production address of the project, not the address of one deployment, because Vercel puts a sign in page in front of the latter that Sent cannot pass. `PUBLIC_BASE_URL` defaults to `https://$VERCEL_PROJECT_PRODUCTION_URL` there. [Going live](docs/going-live.md#vercel) has the steps, the timings and a bug with pooled Postgres addresses that the deploy found and fixed.

## Screenshots

<table width="100%">
  <tr><td width="50%"><img src="docs/screenshots/operator-tenants.png" alt="Operator console: three tenants with their status, live calls against each limit, allowed countries and 30 day usage, under the overview counts" width="100%"><br><sub>Every tenant with its live calls against its limit and its usage.</sub></td><td width="50%"><img src="docs/screenshots/operator-create-tenant.png" alt="Create tenant form with the business name, the choice between a voice agent and this app, the front desk number and the first limit" width="100%"><br><sub>A tenant is created with its own answer route and limits.</sub></td></tr>
  <tr><td width="50%"><img src="docs/screenshots/operator-tenant-detail.png" alt="Tenant page for Maple Street Dental with the Ready status, the actions and the setup checks for the profile, agent, number and limits" width="100%"><br><sub>One tenant: its status, the actions and the setup checks.</sub></td><td width="50%"><img src="docs/screenshots/operator-tenant-limits.png" alt="Limits section of a tenant with 2 of 2 live calls, the allowed countries, the call length and the form that saves them" width="100%"><br><sub>The limits, with the live calls counted against the limit.</sub></td></tr>
  <tr><td width="50%"><img src="docs/screenshots/operator-tenant-calls.png" alt="Usage tiles and a table of recent calls with one call in progress that is marked as counting against the limit, one completed and four turned away for their country or at the concurrent call limit" width="100%"><br><sub>A call in progress is marked as counting. Each call turned away shows who turned it away and why.</sub></td><td width="50%"><img src="docs/screenshots/operator-tenant-details.png" alt="Recent calls of Harbor Realty, including two calls in progress marked as counting, a hidden caller and a caller from France turned away, above the details with the profile, number, desk and callback address" width="100%"><br><sub>The details of a tenant, with the callback address Sent posts to.</sub></td></tr>
  <tr><td width="50%"><img src="docs/screenshots/operator-browser-calling.png" alt="Call from the browser panel before any call, with the three step How to use, Browser line A selected and a line under each control" width="100%"><br><sub>Call from the browser: three steps, and a line under each control.</sub></td><td width="50%"><img src="docs/screenshots/operator-setup.png" alt="Platform setup page with the organization key, the public address, the webhook secret and the call webhook all done" width="100%"><br><sub>Platform setup checks that Sent can reach the app.</sub></td></tr>
</table>

The screenshots are from `npm run demo` on 2026-12-20, so they show the offline mock and fictional tenants, not a real Sent account. Each one is a 1440 by 900 view at twice the pixel density.

## How it works

One Next.js app serves the operator console, the JSON API, the voice callback and the webhook endpoint. Tenants, calls and processed event ids live in SQLite, or in Postgres when `DATABASE_URL` is set.

<p align="center">
  <img src="docs/flow.svg" alt="A caller dials a tenant's number. Sent hands the call to the tenant's voice agent or posts a signed question to the callback endpoint. The callback decides from the store and answers. Signed call webhooks update the live call count. The operator console reads the store and calls the Sent API with the organization key and x-profile-id." width="100%">
</p>

1. The operator creates a tenant such as Maple Street Dental. The app inserts the tenant, creates a sender profile with an idempotency key, creates a voice agent under that profile with the tenant's limits, and turns calls on for a number with `callback_url` and `agent_id`. Each step is saved before the next, so a failed tenant retries from the step that failed.
2. A call arrives. For an agent tenant, Sent hands it to the agent and turns it away itself when the agent is at `max_concurrent_calls`. For a callback tenant, Sent posts a signed question. The app verifies it with the secret of that number, checks the country list, counts the tenant's live calls under a lock and answers within the 2.5 seconds Sent allows.
3. Sent posts signed `call.initiated`, `call.answered`, `call.completed` and `call.failed` webhooks whose `payload.account_id` is the sender profile. The app applies each event id once, never moves a call backwards, and the live count follows.
4. The operator sees live calls against the limit, the reason for each call that was turned away, and 30 days of usage per tenant.

The guides cover the rest:

- Limits are layered. Sent enforces an agent's `max_concurrent_calls` and the account's own cap (`concurrent_call_limit`, 50 by default). This app enforces the tenant's limits on every call question. The console warns when tenant limits add up to more than the account cap. See [How do I limit concurrent calls per customer?](docs/how-do-i-limit-concurrent-calls-per-customer.md)
- `allowed_countries` is matched against the caller on an inbound call and the dialed number on a call the tenant's app places. A hidden caller fails closed. This is this app's rule, and Sent's docs do not say which party Sent matches. See [How do I restrict calling countries per tenant?](docs/how-do-i-restrict-calling-countries-per-tenant.md)
- Isolation has four layers: a profile scoped Sent client, a callback secret per number sealed with the tenant and number as context, attribution by profile and number, and store queries scoped by tenant. See [security](docs/security.md#tenant-isolation).
- A change of limits is written to the agent first and saved only after Sent accepts it. Sent replaces `limits` whole, so all three keys are always sent.
- Suspending a tenant turns its calls away at once and turns its number off at Sent. Deleting one turns the number off, deletes the agent and the profile and removes the tenant.

## Configuration

All settings are environment variables, usually kept in `.env`. [`.env.example`](.env.example) lists each one with a comment. Invalid values stop the app at startup with one message that lists every problem.

| Variable | Default | Description |
| --- | --- | --- |
| `SENT_DM_API_KEY` | required | Sent organization API key. It stays on the server |
| `SENT_SANDBOX` | `false` in code, `true` in `.env.example` | Only the text `true` turns sandbox mode on. Sent then validates profile requests and creates nothing, and agents and numbers of sandbox profiles are simulated locally |
| `SENT_DM_WEBHOOK_SECRET` | empty | Signing secret of the call webhook. Several can be listed, separated by commas, during a rotation. Without it the webhook answers 503 and startup warns |
| `OPERATOR_PASSWORD` | required | Password of the operator console. At least 8 characters, a warning under 12. Values that start with `change-me` are refused |
| `SESSION_SECRET` | required | Signs the session cookies. At least 32 characters. Values that start with `change-me` are refused |
| `SECRETS_KEY` | required | Encrypts each number's callback secret before it is stored. At least 32 characters. Keep it with the database |
| `PLATFORM_NAME` | `Northwind Voice` | Name shown in the pages, up to 60 characters |
| `PUBLIC_BASE_URL` | empty | Public address of the app, `https://` (plain `http://` only for localhost), without credentials, query or fragment. When empty it is read from `VERCEL_PROJECT_PRODUCTION_URL` on Vercel and from `RENDER_EXTERNAL_URL` on Render. Sent is told to post to `<address>/voice/callback`, and the webhook is expected at `<address>/webhooks/sent`. Creating a tenant fails without it |
| `DEFAULT_MAX_CONCURRENT_CALLS` | `5` | Concurrent calls a new tenant starts with, 1 to 10,000 |
| `DEFAULT_ALLOWED_COUNTRIES` | `US` | Countries a new tenant starts with, two letter codes separated by commas. `ALL` allows every country |
| `DEFAULT_MAX_CALL_SECONDS` | `3600` | Longest call a new tenant starts with, 60 to 14400 |
| `DATABASE_POOL_MAX` | `5`, `3` on Vercel | Connections one process keeps to Postgres, 1 to 50 |
| `ACCOUNT_CALL_CAP` | `50` | The concurrent call cap of your Sent account. A tenant limit cannot exceed it, and the console warns when the limits add up to more |
| `PORT` | `3000` | HTTP port, 1 to 65535. `next dev` read it from `.env` when checked on 2026-12-15. With the default 3000 taken, it started on 3001, and `PUBLIC_BASE_URL` and the tunnel then point at the wrong port, so set a free `PORT` when you use a tunnel |
| `TRUST_PROXY` | empty | Number of reverse proxies in front of the app, a positive whole number. The client address is the entry that many places from the right of `X-Forwarded-For`. Unset, the address is unknown and only the overall sign in limit applies |
| `DATABASE_PATH` | `./data/platform.db` | SQLite file, used when no database URL is set |
| `DATABASE_URL` | empty | Postgres connection string. When set, Postgres is used instead of SQLite. `POSTGRES_URL` is read when `DATABASE_URL` is empty. A remote database that requires TLS needs `?sslmode=require` |

On Vercel the app refuses to start without a Postgres URL. The Sent SDK also reads `SENT_BASE_URL`, which the offline setup uses to point the app at the mock.

## HTTP API

The operator routes answer JSON with `Cache-Control: no-store`. A `POST`, `PATCH` or `DELETE` under `/api/` must be `application/json`. When it carries an `Origin` header, that host must be the request host, otherwise the answer is 403. Request bodies are limited to 100 KB. An error has the shape `{ "error": "...", "code"?: "...", "fix"?: "..." }`. The JSON types are in [`lib/client/types.ts`](lib/client/types.ts).

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/healthz` | none | Liveness check. It does not read the database or call Sent |
| `POST` | `/voice/callback` | signature | Sent's `call.request` and `call.input` questions. Verified with the secret of the number in the question. Answers `connectToNumber`, `connectToUser`, `reject` or `hangup`. 401 for an unknown number or a bad signature, 409 for a call id that belongs to another tenant |
| `POST` | `/webhooks/sent` | signature | Sent's `call.*` events. 200 for any signed event it can read or ignores, 401 for a bad signature, 503 without a configured secret, 500 only when the event could not be stored |
| `GET` | `/api/config` | none | Public settings: platform name, sandbox flag, callback address, account cap and the defaults |
| `GET` | `/api/operator/session` | none | Says whether the caller has a valid operator session |
| `POST` | `/api/operator/login` | none | Signs in with `{ "password": "..." }` and sets `operator_session`. Locked after 5 failures in 5 minutes |
| `POST` | `/api/operator/logout` | none | Clears the operator cookie |
| `GET` | `/api/operator/setup` | operator | Platform setup: the key, the public address, the webhook secret and the call webhook, with the next step for each open item. The webhook is read from Sent and cached for 60 seconds. In sandbox mode Sent is not called |
| `POST` | `/api/operator/setup/refresh` | operator | Reads the setup from Sent again |
| `GET` | `/api/operator/unattributed` | operator | The last signed events that no tenant owns |
| `GET` | `/api/operator/tenants` | operator | Lists tenants with status, limits, live calls and 30 day usage, plus totals including the committed limits against the account cap |
| `POST` | `/api/operator/tenants` | operator | Creates a tenant: `name`, `routing` (`agent` or `callback`), optional `billing`, `greeting`, `websocketUrl`, `forwardNumber` (required for `callback`), `number` or `areaCode`, and the limits. Answers 201 with the tenant and, for an agent connected to at a `wss://` address, the one time agent signing secret. 400, 409 (`name_taken`, `number_taken`, `public_url_missing`, Sent's `BUSINESS_031`) or 502 on failure. A failed create answers with the tenant it left behind |
| `GET` | `/api/operator/tenants/:id` | operator | Tenant detail: setup checks, limits, live count, usage and the last 25 calls |
| `PATCH` | `/api/operator/tenants/:id` | operator | Changes `maxConcurrentCalls`, `allowedCountries` (an empty list means every country), `maxCallSeconds`, `greeting` or `forwardNumber`. Limits are written to the agent first |
| `DELETE` | `/api/operator/tenants/:id` | operator | Turns the number off, deletes the agent and the sender profile, then the tenant. A Sent refusal keeps the tenant |
| `GET` | `/api/operator/tenants/:id/calls` | operator | The tenant's calls, newest first. `limit` 1 to 100 (default 25) and `status` |
| `POST` | `/api/operator/tenants/:id/retry` | operator | Retries a `failed` tenant from the step that failed. Any other state answers 409 |
| `POST` | `/api/operator/tenants/:id/refresh` | operator | Reads the number and the agent from Sent again and notices drifted limits |
| `POST` | `/api/operator/tenants/:id/reconcile` | operator | Reads the tenant's recent calls from `GET /v3/voice/calls` and settles calls whose end event was lost |
| `POST` | `/api/operator/tenants/:id/suspend` | operator | Turns calls away here at once, then turns the number off at Sent |
| `POST` | `/api/operator/tenants/:id/resume` | operator | Turns the number back on at Sent, then lifts the suspension |
| `POST` | `/api/operator/tenants/:id/rotate-callback-secret` | operator | Rotates the number's callback secret at Sent and stores the new one |
| `POST` | `/api/operator/tenants/:id/test-callback` | operator | Sends Sent's test question to the callback and returns `{ outcome, message }` |
| `POST` | `/api/operator/tenants/:id/voice-token` | operator | Mints a voice token for browser line `a` to `d` (`{ "line": "a" }`, default `a`) bound to the tenant's number, and returns it as `text/plain` with the identity, number and expiry in `x-voice-*` headers. 409 without a number or while suspended |

## Project layout

```text
multi-tenant-voice-starter/
├── .github/                    CI, CodeQL, dependency review and Dependabot settings
├── app/
│   ├── operator/               Operator pages: sign in, tenant list, Platform setup, create form, tenant detail
│   ├── api/[...path]/route.ts  Every /api route, handled by src/api.ts
│   ├── voice/callback/route.ts The voice callback endpoint
│   ├── webhooks/sent/route.ts  The call webhook endpoint
│   ├── healthz/route.ts        Liveness check
│   ├── error.tsx, not-found.tsx, layout.tsx, page.tsx, globals.css
├── components/                 React components for the pages
├── docs/                       Guides, diagrams and the screenshots
├── lib/client/                 Browser helpers: types, fetch, formatters, form checks, the browser lines
├── public/                     sw.js (the voice client's service worker), the Inter font and its license
├── scripts/                    Demo runner, demo data and traffic, init, webhook setup, mock Sent, simulator, prose check
├── src/
│   ├── sent.ts, errors.ts                  The only code that calls the Sent SDK, and readable messages for Sent errors
│   ├── tenants.ts, views.ts, platform.ts   Tenant lifecycle, status and checks, Platform setup
│   ├── callback.ts, webhook.ts, call-events.ts   The two endpoints Sent calls, and the parsing of call events
│   ├── policy.ts, countries.ts             The decision (suspended, country, concurrency), phone number countries and masking
│   ├── signature.ts, secrets.ts            Signature verification, and sealing of callback secrets
│   ├── api.ts, http.ts, rate-limiter.ts, sessions.ts   JSON routes, CSRF checks and body limits, sign in limiter, signed cookies
│   ├── bootstrap.ts, config.ts, runtime.ts, next-handler.ts, next-auth.ts   Startup, validated environment, one runtime per process
│   └── store.ts, sql-store.ts, sqlite-store.ts, postgres-store.ts   Storage interface, the SQL shared by both stores, the two connections
├── tests/                      The test suite, the fake Sent client and the full stack helper
├── .env.example                Every setting with its default and a comment
├── AGENTS.md, CONTRIBUTING.md, SECURITY.md, LICENSE
├── Dockerfile, docker-entrypoint.sh
├── render.yaml                 Render Blueprint: a Docker web service and a Postgres database
├── vercel.json, .vercelignore  The Vercel region, and what an upload leaves out
├── instrumentation.ts          Starts the runtime and prints the startup notices
└── package.json, biome.json, next.config.ts, tsconfig.json
```

## Testing

```bash
npm test
```

`npm test` runs `tsx --test --test-concurrency=1 tests/*.test.ts` against an in-memory SQLite database. It uses a fake Sent client, a stub of the Sent SDK that records every parameter, and the offline mock over real HTTP, so it never calls the Sent API. On 2026-12-20 the runner reported 504 tests: 502 passed and 2 skipped on SQLite (the two Postgres only tests). CI runs the same suite on Postgres 17, where nothing is skipped. The schema lock test needs no database. The runs against a real Sent account on 2026-12-15, 2026-12-16 and 2026-12-20 were made by hand through the app, not by the suite, and are recorded in [limitations](docs/limitations.md#what-was-checked-against-real-sent). Set `TEST_DATABASE_URL` to run the suite against the Postgres store. The Postgres tests empty the tables of that database, so use a throwaway one:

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

CI runs both projects in its own `e2e` job and keeps the report and traces of a failed run for 14 days.  The suite does not replace the live checks: registering a line, audio, a ringing phone and what Sent really does are in the [manual test plan](docs/manual-test-plan.md) and [limitations](docs/limitations.md#what-the-offline-browser-suite-covers-and-what-it-cannot).

The tests cover the signature check (including a published Standard Webhooks vector), `max_concurrent_calls` and `allowed_countries` decisions with a race of simultaneous calls, idempotent and out of order event handling, tenant isolation, the exact request fields sent to Sent, the limit push order, the callback and webhook over real HTTP against the mock, and the offline demo. What was run, and what was not, is in [Tested and not tested](#tested-and-not-tested), [going live](docs/going-live.md#what-was-checked) and [limitations](docs/limitations.md#what-was-checked-against-real-sent).

## Security

Details are in [docs/security.md](docs/security.md). [SECURITY.md](SECURITY.md) says how to report a problem.

- Call questions and webhooks are verified over the raw bytes with a constant time comparison and a five minute replay window. An unknown number and a bad signature get the same 401.
- Callback secrets are encrypted at rest with AES-256-GCM, bound to the tenant and number, and returned by no route. The organization key, the webhook secret and the callback secrets appear in no response and no log line.
- Sessions are HMAC signed cookies (`HttpOnly`, `SameSite=Lax`, `Secure` on https, 12 hours) bound to the operator password. Sign in is limited to 5 failures in 5 minutes, counted before the password is checked.
- Writes under `/api/` need `application/json` and a matching `Origin` when one is sent. Responses carry `nosniff`, `X-Frame-Options: DENY` and a strict referrer policy.
- Not covered: per process rate limits, two factor sign in, a Content Security Policy and an audit trail.

## FAQ

**Can I give each customer their own phone number and voice agent with Sent?**

Yes. Create a sender profile per customer, a voice agent under it, and turn calls on for a number under the same profile with `agent_id`. Every request after the profile carries your organization key and the customer's `x-profile-id`. See [the three requests](docs/how-do-i-give-each-customer-their-own-voice-agent-and-number.md).

**Does `max_concurrent_calls` apply per agent or per account?**

Per agent, and a call over it fails with `agent_busy`. The whole Sent account also has a concurrent call cap, 50 by default, and a call over that fails with `concurrent_call_limit`. If tenant limits add up to more than the cap, one busy tenant can use another's slots. The console shows the total next to the cap.

**Does `allowed_countries` check the caller or the number dialed?**

Sent's docs call it "the countries the agent may call" and do not say whether an inbound caller is matched. This app's callback checks the caller on an inbound call and the dialed number on a call the tenant's app places, and a hidden caller fails closed. Test real Sent before you rely on its own check.

**Why does every tenant need its own agent, and how many can I have?**

The limits live on the agent, so a shared agent would share them. Sent caps the agents of one sender profile at 20 (checked on 2026-12-15: the 21st create on one profile failed with `BUSINESS_031`, while the account held more than 20 across its profiles). Each tenant is its own profile with its own agent, so the cap does not bound the number of tenants. The app marks a tenant failed and says why if it is ever reached.

**How do I test without a Sent account or a real call?**

`npm run demo`. For a real account, `SENT_SANDBOX=true` has Sent validate the profile request and create nothing, and Sent's `POST /v3/channels/voice/{number}/test` sends your callback a signed test question, which the console's `Test the callback` button runs.

**Does it include the voice agent?**

No. It creates the agent record and binds the number. The program that talks to the caller connects to Sent as described in [Connect a voice agent](https://docs.sent.dm/start/guides/voice-agent-connect). The [ai-voice-receptionist](https://github.com/sentdm-examples/ai-voice-receptionist) example is one.

More answers are in the [FAQ](docs/faq.md): choosing a platform, signature verification in Node, duplicate and out of order webhooks, why the callback must answer in 2.5 seconds, what happens to a turned away caller, and what to test by hand.

## Limitations

- Checked against real Sent on 2026-12-15 and 2026-12-16, with a test account: profile, agent, limit and webhook requests, a tenant created with a new number (Auto Charge on) and read back at Sent, Sent's signed test question passing the app's signature check, the signed `call.*` webhook deliveries of real calls, and the shape of real call records. Browser calls showed the callback decision, the concurrent call limit, Sent's own `agent_busy` and the tenant's call webhooks at work, and two browsers measured test tones crossing the call in both directions. On 2026-12-20 a person heard synthesized speech in both directions in a call between two browser lines. Suspend, resume, rotate, reconcile, a limits change and delete were run on a real number. Not checked: a call from a phone, a real microphone, Sent's `allowed_countries` on a caller from another country, what a number costs, and a Render deploy. [Limitations](docs/limitations.md#what-was-checked-against-real-sent) lists each check and what is still open.
- Sent's own `allowed_countries` on an inbound caller is unobserved, because it needs a caller in another country. The mock enforces `agent_busy` and the account cap from the docs, and not `allowed_countries`.
- Operator console and JSON API only. No tenant users, no tenant portal, one shared operator password and no audit trail. Browser calling is for the operator. A person heard its audio on 2026-12-20 with a fake microphone playing speech, and nobody has tried a real microphone.
- No voice agent runtime. One number per tenant.
- The callback routes two shapes: an inbound call rings the tenant's desk, and a call the tenant's app places goes to what it dialed. No menus, recording or conference rooms.
- A tenant's `max_call_seconds` is enforced by Sent on agent calls only.
- No per tenant spend limit or call rate limit. The caller's country on an agent call is known only after `Reconcile calls`.
- With SQLite, run one instance. A lost or changed `SECRETS_KEY` makes every stored callback secret unreadable.
- Deleting a tenant deletes its Sent profile, which Sent accepts while the profile still holds an agent. After it, Sent answered `404` for the number, and the number was gone from the organization's list. Whether it returns to Sent's inventory was not observed.

The full list is in [limitations](docs/limitations.md). What to check by hand before you trust the example is in the [manual test plan](docs/manual-test-plan.md).

## Related examples

- [multi-tenant-messaging-starter](https://github.com/sentdm-examples/multi-tenant-messaging-starter): the same tenant model for texts.
- [ai-voice-receptionist](https://github.com/sentdm-examples/ai-voice-receptionist): a voice agent that answers a number.
- [web-call-button](https://github.com/sentdm-examples/web-call-button): a web call button with department routing and phone fallback on `@sentdm/voice-client`.
- [mid-call-messaging](https://github.com/sentdm-examples/mid-call-messaging): send a text during a call.
- [missed-call-text-back](https://github.com/sentdm-examples/missed-call-text-back): a missed call webhook that sends a text.
- [webhook-receivers](https://github.com/sentdm-examples/webhook-receivers): signed webhook receivers in Express, FastAPI and Gin.
- [two-way-support-bot](https://github.com/sentdm-examples/two-way-support-bot): two way messaging with a human handoff.

## License

[MIT](LICENSE), copyright Sent.
