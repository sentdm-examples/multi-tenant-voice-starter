# Security policy

## Reporting a vulnerability

Report security problems privately through the repository's Security tab, using "Report a vulnerability". Do not open a public issue. The maintainers answer within a few days.

## What is checked automatically

- Dependabot opens pull requests for outdated and vulnerable npm packages, GitHub Actions and the Docker base image every week.
- `npm audit` runs in CI and fails the build on a high or critical advisory.
- A dependency review runs on every pull request and fails it when a new package carries a high severity advisory.
- CodeQL scans the TypeScript and JavaScript code on every push and every week. The `tests/` folder is excluded.
- GitHub secret scanning and push protection block commits that contain API keys or signing secrets.
- Biome lints for common bugs and unsafe patterns. The prose check rejects dashes, stock phrases and placeholder names.

## Secrets

The app reads every secret from environment variables: `SENT_DM_API_KEY`, `SENT_DM_WEBHOOK_SECRET`, `OPERATOR_PASSWORD`, `SESSION_SECRET`, `SECRETS_KEY` and the database URL. Never commit `.env`. If a key is exposed, rotate it in the Sent dashboard first and then update the environment. Changing `SESSION_SECRET` signs out the operator. Changing `SECRETS_KEY` makes every stored callback secret unreadable, so rotate each number's callback secret afterwards.

The Sent organization key stays on the server. It is never sent to the browser, never logged and never stored in the database. The one time API key that Sent returns when it creates a sender profile is discarded. The callback secret of each number is stored encrypted and is returned by no route.

## Tenant isolation

Every voice request for a tenant carries the `x-profile-id` of its own sender profile. A call question is verified with the secret of the number it names, and a call event is applied to a tenant only when its profile id and its number both belong to that tenant. A call id belongs to one tenant. Reports about a gap in this isolation are in scope for this policy.
