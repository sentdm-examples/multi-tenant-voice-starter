# AGENTS.md

This repository is an open source example: a multi-tenant voice platform starter on Sent, in TypeScript with Next.js 16 (Node 22.13 or newer). One tenant is one Sent sender profile with its own voice agent or callback, phone number and call limits. The first screen of the README is the best summary.

## Run it

- `npm install`
- `npm run demo` runs everything offline against a local stand in for Sent. It needs no account, no key and no `.env`, and it places no call. Ctrl+C stops it.
- `npm test` runs the suite on an in-memory SQLite database. Set `TEST_DATABASE_URL` to a throwaway Postgres database to run it on Postgres too, and note that it empties the tables of that database.
- `npm run typecheck`, `npm run lint`, `npm run lint:prose`, `npm run check` (all of them plus tests and `npm audit`).
- `npx tsx --test tests/<file>.test.ts` runs one test file.

## Rules a change must keep

- `src/sent.ts` is the only file that imports `@sentdm/sentdm`. Tenant code gets a `ProfileApi`, which always sends the tenant's `x-profile-id`. Never add a voice request that can run without it.
- The callback (`src/callback.ts`) reads only the database. Sent waits 2.5 seconds per attempt, so it must make no network request.
- A callback question is verified with the secret of the number it names, over the raw bytes. An unknown number and a bad signature get the same `401` body.
- The webhook (`src/webhook.ts`) answers `200` for any signed event it can read or chooses to ignore. Only a failure to store an event answers `500`.
- A call only moves forward and the first final state stays. Every event id is applied once. The admission decision and the live count are one transaction under the tenant's lock.
- A change to the limits is written to the agent at Sent first, and saved here only after Sent accepts it. `updateAgent` always sends the whole `limits` object.
- Callback secrets are sealed with `SECRETS_KEY` and never returned by an API route or shown. Caller numbers are stored with the middle starred.
- The `Store` interface has two implementations that share `src/sql-store.ts`. A schema or query change must pass on SQLite and on Postgres.
- Field names come from Sent's docs and OpenAPI document, never from memory. `tests/sent.test.ts` pins them.
- Docs and UI text are plain sentences. `npm run lint:prose` rejects dashes, stock phrases, placeholder names and bold label bullets. A guide in `docs/` may be titled with a question on its first line.
- Use fictional US businesses and `+1 212 555 01xx` style numbers in tests, docs and screenshots.
- Never commit a real phone number, a live account number, a tenant or profile id from a live run, or a secret. Tests that need a secret build it at run time (`fakeSecret()` in `tests/helpers.ts`), because a contiguous `whsec_` literal trips GitHub secret scanning. The one published Standard Webhooks vector in `tests/signature.test.ts` is split in two parts for the same reason. Check with `git grep -n -E 'whsec_[A-Za-z0-9+/=]{8,}'`, which must print nothing.
- Screenshots in `docs/screenshots/` are all 16:10, 2880 by 1800 (a 1440 by 900 view at twice the density), light theme, taken from `npm run demo` with its fictional data, never from a live app, and never full page: each one is a deliberate crop of one region, scrolled so the point of the screen is in view. A screen that needs more height becomes two shots. Optimise them to under 350 KB each and keep the README gallery an even grid of equal width cells.
- The browser calling panel (`components/BrowserCallPanel.tsx`) places real, billed calls. Its token route mints only for a signed in operator, with the tenant's `x-profile-id` and number. `public/sw.js` must stay a copy of the file in `@sentdm/voice-client`, and a test checks that. The panel is described in `docs/browser-calling.md`: keep the two in step, and keep what was observed apart from what was not.
- A test opens one `createTestApp()` and no second one: on Postgres every app shares the same database, and tenant ids are the same in each, so a second app collides with the first (CI caught this once).
- Deploy files: `render.yaml` is a Render Blueprint (a Docker web service and a paid Postgres database, no free plans: a sleeping service would miss the 2.5 second callback) and must keep passing Render's schema, `https://render.com/schema/render.yaml.json`, and `tests/deploy.test.ts`. `vercel.json` must not have a `framework` or `functions` key while `render.yaml` exists: Vercel's CLI reads `render.yaml` as services and refuses them (seen on 2026-12-16). The README's two deploy buttons are pinned by the same test. `PUBLIC_BASE_URL` is read from `RENDER_EXTERNAL_URL` or `VERCEL_PROJECT_PRODUCTION_URL` when unset.
- The Dockerfile keeps `chmod -R a+rX /app` after the last `COPY`, because `COPY` keeps the modes of a checkout and the app runs as `node`. Build from a copy with every file at mode 600 to check it. The image is not run in CI.
- The Postgres schema is created under a transaction scoped advisory lock (`createPostgresSchema`). A session scoped lock leaks behind a pooled address such as Neon's and hangs every start.

## Where things are

`README.md` has the layout. `docs/architecture.md` says which file decides what. `docs/browser-calling.md` covers the browser panel and `docs/going-live.md#vercel` the Vercel deploy (`vercel.json`, `.vercelignore`, a Postgres `DATABASE_URL`). `scripts/mock-sent.ts` is the offline stand in for Sent and for the voice gateway.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
