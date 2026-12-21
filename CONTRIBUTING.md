# Contributing

## Setup

1. Install Node 22.13 or newer.
2. Run `npm install`.
3. To try the app without a `.env` file or a Sent account, run `npm run demo`. It starts an offline stand in for Sent and the app with three fictional demo tenants and a few simulated calls. Ctrl+C deletes its temporary files.
4. For a real setup, run `npm run init`. It writes `.env` with generated secrets and sandbox mode on, and it refuses to overwrite an existing `.env` unless `-- --force` is given. Keep `SENT_SANDBOX=true` during development.
5. Run `npm run dev`. It starts Next.js on port 3000 with a SQLite file in `data/`.

## Checks

Run `npm run check` before opening a pull request. It runs the typecheck for the app, the scripts, the tests and the `e2e` folder, the Biome lint, the prose check, `npm test` and `npm audit`. CI runs the same steps and also runs `npm run build`.

`npm test` runs the tests in `tests/` against an in-memory SQLite database, a fake Sent client, a stub of the Sent SDK and the offline mock, so it never calls the Sent API. Set `TEST_DATABASE_URL` to a Postgres connection string to run the same suite against the Postgres store as well. The Postgres tests empty the tables of that database, so use a throwaway database.

```sh
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/platform_test npm test
```

To run one test file, use `npx tsx --test tests/<file>.test.ts`.

`npm run e2e` runs the browser suite in `e2e/` with Playwright against the offline demo: run `npx playwright install` once, then `npm run e2e`. It builds the app first, starts the demo on ports 3100 and 4110 (and a second one on 3200 and 4210), and drives Chrome (Chromium) in a desktop window and a phone sized window. `npm run e2e:engines` runs a short smoke subset on Firefox and WebKit (CI job `e2e (firefox and webkit smoke)`), which needs `npx playwright install firefox webkit` once. `npm run e2e:headed` shows Chromium in a window, slowed down. CI runs it in its own `e2e` job and keeps the report and the traces of a failed run for 14 days. Run it for a change to a page, to the callback or to the mock. It does not replace the live checks in [the manual test plan](docs/manual-test-plan.md).

The prose check (`npm run lint:prose`) fails on dashes, stock marketing words, "not just X but Y" phrasing, placeholder names and bold label bullets. It is a local pattern check, not an AI detector. Add `lint-prose: ignore` to a line that has to stay as it is.

## Changing the store

The `Store` interface in `src/store.ts` has two implementations, `src/sqlite-store.ts` and `src/postgres-store.ts`, over the SQL in `src/sql-store.ts`. A change to the SQL needs to pass on both, and schema statements stay idempotent so a restart on an existing database works.

## Changing what the app sends to Sent

Take field names from Sent's docs or its OpenAPI document, and add the exact request body to `tests/sent.test.ts`. All Sent requests go through `src/sent.ts`. A voice request for a tenant must carry its `x-profile-id`.

## Sample data

Use fictional US businesses and `+1 212 555 01xx` style phone numbers in tests, docs and screenshots. Never commit a real key, number or address.

## Pull requests

- Make one change per pull request.
- Explain why the change is needed, not only what it does.
- Keep the existing style: strict TypeScript, no comments unless they are needed, and plain wording in docs and UI text.

## Reporting security issues

Open a private security advisory on GitHub. Do not file a public issue that contains credentials or phone numbers.
