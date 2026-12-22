# Going live

A path from the offline demo to a first real tenant. Steps 1 to 4 were run against a real Sent account on 2026-12-15 and 2026-12-16, up to and including the signed callback test. A phone call into the number was not placed. Each step says what to look for. [What was checked](#what-was-checked) lists what was run and what was not, and the [manual test plan](manual-test-plan.md) has the exact live test with a real number, what to dial and what to look for.

## What you need

- A Sent account and an organization API key from the [dashboard](https://app.sent.dm/dashboard/api-keys).
- Voice calls available on the account. The voice pages read for this repository disagree on how: an older saved copy says to contact support@sent.dm, and the live concept page says calls are available on every account. The test account could create agents and read and test voice numbers without any visible request, which does not tell whether yours does. Ask Sent if a request answers `403` with `BUSINESS_023`.
- A public https address for this app. Sent calls only addresses on a public host, so a laptop needs a tunnel.
- Billing set up at Sent. A call placed from an app and a leg to a phone need a balance above zero, and the call fails with `insufficient_balance` otherwise. A completed call is charged by the minute.
- Auto Charge turned on at Sent (Billing in the dashboard) before a tenant can get a new number. On the test account it was the only missing item: with it off, every request for a new number, in sandbox mode too, answered `403 BUSINESS_034` ("The account is not ready to run agents", `billing_auto_charge`), and with it on the same tenant request succeeded. The console shows Sent's text, and a tenant that fails at the number step keeps its profile and agent and can be retried.
- For a new number: a number is requested from Sent when the tenant is created. Sent does not state the price of a number. A number the account already holds cannot be given to a tenant: Sent counts only numbers the tenant's own profile holds (`400 BUSINESS_022`).

## 1. Configure

```bash
npm install
export SENT_DM_API_KEY=your_organization_key   # or leave it out and edit .env afterwards
npm run init -- --public-url https://your-public-url
```

`npm run init` writes `.env` with generated `SESSION_SECRET` and `SECRETS_KEY`, a generated operator password and `SENT_SANDBOX=true`. It refuses to overwrite an existing `.env` (use `-- --force`) and never prints a secret. Read the operator password from `.env`.

Keep `SECRETS_KEY` with the database. It encrypts every number's callback secret, so a database restored with another key cannot answer calls.

## 2. Look in sandbox mode first

With `SENT_SANDBOX=true`, Sent validates the sender profile request and creates nothing, and the app simulates agents and numbers for sandbox profiles locally. Run `npm run dev`, sign in at `/operator`, open `/operator/setup` and create a tenant. You see the form, the limits and the checks without cost. Sandbox mode cannot show a real call.

## 3. Register the webhook

```bash
npm run setup:webhook -- https://your-public-url --write-env
```

The script creates one webhook with `event_types: ["call"]` and `is_inheritable: true`, so every sender profile's call events arrive at `POST /webhooks/sent`. It prints the signing secret once, and `--write-env` saves it as `SENT_DM_WEBHOOK_SECRET`. `--force` replaces an existing webhook for the same address. Restart the app afterwards. Platform setup shows the webhook as done when Sent holds an active, inheritable webhook for that address that subscribes to `call`.

## 4. Turn sandbox off and create the first tenant

Set `SENT_SANDBOX=false`, restart, and create one tenant with an area code, or without one for any US number. Then:

1. Open the tenant. The checks show the profile, the agent, the number, where calls are routed, the limits and the callback secret.
2. Press `Test the callback`. Sent posts a signed test question to your address and the page shows the outcome. `ok` means your endpoint answered with a valid answer. `http_error` with `401` means the secret does not match. On 2026-12-16 this returned `ok` for a real tenant number, with the signature checked against the secret the app stored.
3. For an agent tenant, wait for the number to read `agent` (press `Refresh from Sent`). Sent says calls follow within about an hour.
4. Place a call to the number from a phone you control. The call appears on the tenant page within a few seconds, with its status and, when it ends, its length and price.
5. Place calls over the limit and from a country outside the list and read the reasons.
6. No phone? Use `Call from the browser` on the tenant page: [calling from the browser](browser-calling.md) says what each dial exercises, what was observed and the click by click steps. It places calls as the tenant's number, so they go through the tenant's callback and limits. It does not replace a call from a phone to the number, which is what reaches the agent.

## 5. Deploy

The app is one Node process with SQLite or Postgres, and it ships a Dockerfile, a Render blueprint and a Vercel configuration. The README has the Render and Vercel buttons. Whatever the host, the order is the same: deploy, register the webhook for the address the host gave you, put its secret into the host, redeploy, then create a tenant.

```bash
docker build -t multi-tenant-voice-starter .
docker run -p 3000:3000 --env-file .env -v voice-data:/app/data multi-tenant-voice-starter
```

`--env-file` reads the variables from `.env` without quotes, which `npm run init` writes. The volume keeps the SQLite file in `/app/data`. Leave it out and set `DATABASE_URL` to use Postgres. The image checks `/healthz` every 30 seconds.

Variables every host needs:

| Variable | Value |
| --- | --- |
| `SENT_DM_API_KEY` | The Sent organization key |
| `SENT_DM_WEBHOOK_SECRET` | The signing secret the webhook script printed |
| `OPERATOR_PASSWORD` | 12 or more characters |
| `SESSION_SECRET` | 32 or more random characters, from `openssl rand -base64 48` |
| `SECRETS_KEY` | 32 or more random characters, kept with the database |
| `PUBLIC_BASE_URL` | The public `https://` address. Left out, it is read from `RENDER_EXTERNAL_URL` on Render and from `VERCEL_PROJECT_PRODUCTION_URL` on Vercel |
| `DATABASE_URL` | A Postgres URL. Required for more than one instance and on Vercel |
| `TRUST_PROXY` | `1` behind one proxy |
| `ACCOUNT_CALL_CAP` | The concurrent call cap of your Sent account |
| `DATABASE_POOL_MAX` | Optional. Connections one process keeps to Postgres: 5, or 3 on Vercel |

### Docker

The image is two stages: the build stage runs `npm run build`, and the final stage holds Next.js's standalone output and runs as the `node` user. The entrypoint makes `/app/data` writable by `node` and then drops root. `RUN chmod -R a+rX /app` makes every file readable even when the checkout has files that only their owner can read, because `COPY` keeps modes. Without it a build from such a checkout left `public/` (the font and `sw.js`) readable by root only.

Checked on 2026-12-16 (Docker Desktop, arm64, against the offline mock of Sent, which the container reached through a forwarder on the host):

- A build from a copy of the tree with every file at mode 600 and every directory at 700: the first build left `public/` unreadable for `node`, and after the fix `/operator`, `/sw.js` and the font answered `200`.
- The same image with Postgres 17 in a second container and `DATABASE_URL` set, and the same image with a volume and SQLite. In both, `/healthz`, `/operator` and sign in worked, a tenant was created through the API against the mock, `Test the callback` answered `ok` (the mock reached the container's published port), two simulated calls were decided (one connected, one turned away for its country) and their signed webhooks were applied.
- The process ran as `node` (uid 1000), the container reported `healthy`, and after `docker restart` the tenant was still there (Postgres and volume).
- A linux/amd64 image, which is what Render builds from this Dockerfile, was built on the arm64 machine with `docker buildx build --platform linux/amd64` (104 MB) and run under emulation with Postgres 17 and the offline mock. `/healthz`, `/operator` and `/sw.js` answered, a tenant was created and reached `ready` after a refresh, `Test the callback` answered `ok` (the mock reached the container), the container reported `healthy`, the server process ran as uid 1000, and the tenant was still there after `docker restart`. Simulated calls were not placed in this run.
- Not run: a real Sent account from inside a container.

### Render

[`render.yaml`](../render.yaml) is a Blueprint with one Docker web service (`0.5c-512mb`, health check `/healthz`, port 3000) and one Postgres database (`0.1c-256mb`, reachable only over Render's private network). It validates against Render's published schema (`https://render.com/schema/render.yaml.json`) with 0 errors, a test parses it and checks the health path, the plans, the database link and the required variables, and the plan names match Render's Blueprint docs of 2026-12-16.

- Cost, from Render's pricing page of 2026-12-16: 7 US dollars a month for the web service, 6 for the database, and 0.30 per GB a month for its storage. It is not a free tier. The free plans are left out on purpose: a free web service spins down after 15 minutes without traffic and the first call would hit a sleeping service, while Sent waits 2.5 seconds, and a free database expires 30 days after it is created.
- `DATABASE_URL` comes from the database (`fromDatabase`, `connectionString`, the private address). `SESSION_SECRET` and `SECRETS_KEY` are generated. Keep `SECRETS_KEY` with the database, because it seals every number's callback secret.
- `SENT_DM_API_KEY`, `OPERATOR_PASSWORD` and `SENT_DM_WEBHOOK_SECRET` are asked for at creation. The webhook secret does not exist yet, so enter a placeholder and replace it after step 4 of the Vercel list below, which is the same on Render: `npm run setup:webhook -- https://<service>.onrender.com --write-env`, then set the variable and let Render redeploy.
- `SENT_SANDBOX` starts as `true`. Set it to `false` in the service environment when you want real profiles, agents and numbers, and turn on Auto Charge at Sent first.
- `PUBLIC_BASE_URL` is not in the file. The service address is known only after the first deploy, and the app reads `RENDER_EXTERNAL_URL`. Set `PUBLIC_BASE_URL` for a custom domain.
- Render: the blueprint passes Render's published schema and a test. The Docker checks above cover the container. On your first Render deploy, watch the first start, the private connection to the database and the health check at `/healthz`.

### Vercel

The app runs on Vercel as functions: a callback, a webhook, the console and its API. There is no long lived process, so Postgres is required and the app refuses to start without `DATABASE_URL`. [`vercel.json`](../vercel.json) selects Next.js and the `iad1` region, which is next to the `aws-us-east-2` database used for the check below. Put the function and the database in the same region, because the callback has 2.5 seconds. [`.vercelignore`](../.vercelignore) keeps `.env` out of an upload.

The button in the README clones the repository, adds a Neon database through the Vercel integration (it sets `POSTGRES_URL`, which the app reads when `DATABASE_URL` is empty) and asks for `SENT_DM_API_KEY`, `OPERATOR_PASSWORD`, `SESSION_SECRET`, `SECRETS_KEY` and `SENT_SANDBOX`. `SENT_DM_WEBHOOK_SECRET` is left for the second step. [`vercel.json`](../vercel.json) has no `framework` key. The project `multi-tenant-voice-starter-demo` deployed from the pull request branch that way, with the project preset Next.js, was created on 2026-12-16 and was redeployed on 2026-12-20 and 2026-12-21, and the app answered `/healthz` and `/sw.js`. On 2026-12-16 a deploy with `"framework": "nextjs"` failed with ``The top-level property `framework` cannot be used with `services` ``, because Vercel's CLI reads `render.yaml` as a set of services. If `vercel link` gives your project the `services` preset because `render.yaml` sits next to it and the first deploy fails, set the framework preset to Next.js in the project settings, or add `"framework": "nextjs"` to `vercel.json` and deploy again (a sibling example deployed that way on 2026-12-22). The project then lists its function as a service, which was not seen to change anything.

1. Create a project and a Postgres database. The pooled address of a Neon database works.
2. Set the variables of the table above in Production. `PUBLIC_BASE_URL` can be left out: on Vercel it defaults to `https://$VERCEL_PROJECT_PRODUCTION_URL`. `TRUST_PROXY=1`.
3. Use the production address of the project (`<project>.vercel.app`), and not the address of one deployment. Vercel puts a sign in page in front of deployment addresses, and Sent cannot pass it: on 2026-12-16 the production address answered `/healthz` with 200 and the address of one deployment answered 302.
4. Deploy, then register the webhook for the production address with `npm run setup:webhook -- https://<project>.vercel.app`, set `SENT_DM_WEBHOOK_SECRET` from its output, and deploy again. The script does not need the app to be running.
5. Create a tenant. The new number is requested while the request is open, and the request made three calls to Sent in turn and took about 30 seconds on 2026-12-16, so the API route has `maxDuration` 60.

Limits of the functions: the callback route has `maxDuration` 10 and the webhook route 30, but what matters is the 2.5 seconds Sent waits per question. Observed on 2026-12-16: `Test the callback` answered `ok` on a function that had been idle for seven minutes (the whole round trip took 3.6 seconds, including the console function and the database waking), and a warm round trip took 0.5 to 1.6 seconds. A cold start opens the database and creates the schema if it is missing, about ten statements. The cold start of the callback function alone was not timed, so watch `callback_timeout` in the call failures of a busy tenant. Sign in limits and caches are per instance.

The Postgres store creates its schema under a transaction scoped advisory lock. A first version used a session scoped lock, which leaked behind the PgBouncer of a pooled Neon address: every later start waited on it, and on Vercel every request, `/healthz` included, timed out. The lock is now transaction scoped, and a test pins it.

## 6. Before real customers

- Put the tenant limits where they add up to at most `ACCOUNT_CALL_CAP`, or accept that one busy tenant can use another's slots.
- Set `DEFAULT_ALLOWED_COUNTRIES` to the countries you serve. The default is `US`.
- Use Postgres for anything that must survive a host restart without a volume.
- Rotate a callback secret and confirm a call still works. The old secret stops signing at once.
- Watch the unattributed events list at `GET /api/operator/unattributed`. An event that no tenant owns means a profile or number the app does not know.
- Read [limitations](limitations.md) and [security](security.md).

## What was checked

This repository was built on 2026-12-15. See the Testing section of the README for the exact commands and counts. In short:

- The test suite ran against SQLite and against Postgres, with a fake Sent client, a stub of the Sent SDK and the offline mock.
- `npm run demo` was run and its output read. The demo creates tenants through the app's own API against the mock.
- On 2026-12-16 the Docker image was built and run, with Postgres and with a volume, against the offline mock (see [Docker](#docker)). That found one bug, files unreadable for `node` when the checkout has 600 modes, which is fixed. `render.yaml` was validated against Render's schema, and the Vercel settings were checked with a throwaway deploy.
- On 2026-12-15 the app ran against a real Sent account through a tunnel, first with `SENT_SANDBOX=true` and then with it off. Observed: the profile, agent and limit requests with `x-profile-id`, the webhook registered by `npm run setup:webhook` and its signed `call.*` deliveries, the platform setup page, retry and delete of a tenant that failed at the number step, and the shape of the account's real call records. Bugs that this found and that are fixed: the profile request lacked the required `short_name`, sandbox profiles used an id that does not exist at Sent, and a `403` was reported as a bad API key.
- On 2026-12-16, with Auto Charge on, a tenant (agent routing, area code 208, one concurrent call, US and IN) was created through the app: status `ready`, a new number, a profile and an agent. Read back at Sent with `x-profile-id`, the number was `ACTIVE`, routed to the agent, had a callback URL, and the agent held the configured limits. `Test the callback` returned `ok`, so Sent's signed question reached `/voice/callback` and the signature check passed. A fresh webhook was registered over the tunnel and the setup page showed all four items done. [Limitations](limitations.md#what-was-checked-against-real-sent) has the full table.
- On 2026-12-16 browser calling and a Vercel deployment were checked on the same account: a token, registration, a call turned away for its country, a call between two browser lines that completed with a price and arrived as webhooks for the tenant, and a call turned away at the concurrent call limit, locally and on Vercel. A second pass the same day measured audio with two browsers and test tones (right pitch, both ways, locally and on Vercel), ringing (20 of 20 calls reached the other tab), a call to the tenant's own number with a test agent connected, Sent's `agent_busy`, suspend, resume, rotate and reconcile on a real number, a limits change read back at Sent, the effect of deleting a tenant, and the cold start of the callback on Vercel. That pass found three bugs, all fixed: a suspended tenant's callback test gave a wrong explanation, a limits change that Sent said changed nothing was reported as an error, and reconcile restarted the clock of a stuck call. See [calling from the browser](browser-calling.md) and the [limitations table](limitations.md#what-was-checked-against-real-sent).
- On 2026-12-20 a person listened to a call between two browser lines on the Vercel demo and heard both voices, in both directions. The voices were synthesized speech played by each window's fake microphone ([What a person heard](browser-calling.md#what-a-person-heard)). The same day a person answered two real phone calls rung from the panel: one to the person's own phone, and one to the tenant's own number, which came back into the number, was forwarded by the app to the front desk phone and answered ([Two real phone calls from the panel](browser-calling.md#two-real-phone-calls-from-the-panel)). The [manual test plan](manual-test-plan.md) has the checks to repeat yourself with a real microphone, a separate handset and a call from another country.

## Check it yourself

The checks that need a person with headphones and a phone are in [What should I test by hand before I trust this repo?](manual-test-plan.md), each with its commands, its expected result and its cost. To run them, place those calls, press `Reconcile calls` (it fills in the caller's country) and read the reasons of any call turned away.
