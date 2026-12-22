import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';

// The deploy files cannot be run in a test, so these pin what the hosts read: the Render blueprint, the Dockerfile that Render builds,
// vercel.json and the two buttons of the README. The blueprint was also validated against Render's published JSON schema once, by
// hand, with 0 errors.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

interface EnvVar {
  key: string;
  value?: string;
  sync?: boolean;
  generateValue?: boolean;
  fromDatabase?: { name: string; property: string };
}
interface Blueprint {
  databases: { name: string; plan: string; ipAllowList?: unknown[] }[];
  services: { type: string; name: string; runtime: string; plan: string; healthCheckPath: string; disk?: unknown; envVars: EnvVar[] }[];
}

const blueprint = parse(read('render.yaml')) as Blueprint;
const service = blueprint.services[0]!;
const env = (key: string) => service.envVars.find((entry) => entry.key === key);

// Plan ids that Render's Blueprint docs list for a web service and for a database on 2026-12-16, without the free plans.
const WEB_PLANS = ['0.5c-512mb', '1c-2g', '2c-4g', '2c-8g', '2c-16g', '4c-8g', '4c-16g', '4c-32g', '8c-16g', '8c-32g', '8c-64g'];
const DATABASE_PLANS = ['0.1c-256mb', '0.5c-1g', '1c-2g', '1c-4g', '2c-4g', '2c-8g', '2c-16g', '4c-16g', '4c-32g', '8c-32g', '8c-64g'];

test('the blueprint is one Docker web service with the health check the app serves', () => {
  assert.equal(blueprint.services.length, 1);
  assert.equal(service.type, 'web');
  assert.equal(service.runtime, 'docker');
  assert.equal(service.healthCheckPath, '/healthz');
  assert.ok(existsSync(new URL('../app/healthz/route.ts', import.meta.url)));
  assert.equal(service.disk, undefined, 'Postgres holds the data, so no disk');
});

test('the plans are paid plans that exist, because a free web service sleeps and the callback has 2.5 seconds', () => {
  assert.ok(WEB_PLANS.includes(service.plan), service.plan);
  assert.equal(blueprint.databases.length, 1);
  assert.ok(DATABASE_PLANS.includes(blueprint.databases[0]!.plan), blueprint.databases[0]!.plan);
  assert.notEqual(service.plan, 'free');
  assert.notEqual(blueprint.databases[0]!.plan, 'free');
});

test('the database is reached over the private network and its address is DATABASE_URL', () => {
  const database = blueprint.databases[0]!;
  assert.deepEqual(database.ipAllowList, []);
  assert.deepEqual(env('DATABASE_URL')?.fromDatabase, { name: database.name, property: 'connectionString' });
});

test('the secrets are asked for or generated and never written into the file', () => {
  for (const key of ['SENT_DM_API_KEY', 'SENT_DM_WEBHOOK_SECRET', 'OPERATOR_PASSWORD']) {
    assert.equal(env(key)?.sync, false, key);
    assert.equal(env(key)?.value, undefined, key);
  }
  for (const key of ['SESSION_SECRET', 'SECRETS_KEY']) {
    assert.equal(env(key)?.generateValue, true, key);
    assert.equal(env(key)?.value, undefined, key);
  }
});

test('a first deploy is sandbox, behind one proxy, on the port the image listens on', () => {
  assert.equal(env('SENT_SANDBOX')?.value, 'true');
  assert.equal(env('TRUST_PROXY')?.value, '1');
  const imagePort = /ENV[^\n]*\bPORT=(\d+)/.exec(read('Dockerfile'))?.[1] ?? /^\s+PORT=(\d+)/m.exec(read('Dockerfile'))?.[1];
  assert.ok(imagePort);
  assert.equal(env('PORT')?.value, imagePort);
  assert.match(read('Dockerfile'), new RegExp(`EXPOSE ${imagePort}`));
});

test('PUBLIC_BASE_URL is left to the app, which reads RENDER_EXTERNAL_URL', () => {
  assert.equal(env('PUBLIC_BASE_URL'), undefined);
  assert.match(read('src/config.ts'), /RENDER_EXTERNAL_URL/);
});

test('every variable of the blueprint is one the app reads', () => {
  const source = read('src/config.ts');
  for (const { key } of service.envVars) assert.ok(source.includes(`'${key}'`), key);
});

test('the Dockerfile makes /app readable for the node user, because COPY keeps the modes of the checkout', () => {
  const docker = read('Dockerfile');
  assert.match(docker, /chmod -R a\+rX \/app/);
  assert.match(docker, /HEALTHCHECK[^\n]*\/healthz/);
  assert.match(docker, /ENTRYPOINT \["\.\/docker-entrypoint\.sh"\]/);
  assert.match(read('docker-entrypoint.sh'), /exec runuser -u node --/);
  assert.ok(docker.indexOf('chmod -R a+rX /app') > docker.lastIndexOf('COPY --from=build'), 'the chmod has to come after the last COPY');
});

// The demo project deployed with this file as it is (project preset Next.js). A deploy with a framework key failed on 2026-12-16 with the
// services error, and a project linked next to render.yaml can get the services preset: see the Vercel section of docs/going-live.md.
test('vercel.json has no framework or functions key and keeps the region', () => {
  const vercel = JSON.parse(read('vercel.json')) as Record<string, unknown>;
  assert.ok(existsSync(new URL('../render.yaml', import.meta.url)));
  assert.equal('framework' in vercel, false);
  assert.equal('functions' in vercel, false);
  assert.deepEqual(vercel.regions, ['iad1']);
});

const readme = read('README.md');
const hrefs = [...readme.matchAll(/<a href="(https:\/\/(?:render\.com|vercel\.com)[^"]+)"/g)].map((match) => match[1] as string);
const REPOSITORY = 'https://github.com/sentdm-examples/multi-tenant-voice-starter';

test('the README has one Render button and one Vercel button, both for this repository', () => {
  assert.equal(hrefs.length, 2);
  const render = hrefs.find((href) => href.startsWith('https://render.com/deploy'));
  assert.equal(render, `https://render.com/deploy?repo=${REPOSITORY}`);
  const vercel = new URL(hrefs.find((href) => href.startsWith('https://vercel.com/new/clone')) as string);
  assert.equal(vercel.searchParams.get('repository-url'), REPOSITORY);
  assert.equal(vercel.searchParams.get('project-name'), 'multi-tenant-voice-starter');
  assert.equal(vercel.searchParams.get('repository-name'), 'multi-tenant-voice-starter');
});

test('the Vercel button asks for what the app needs first and gets Postgres from the Neon integration', () => {
  const url = new URL(hrefs.find((href) => href.startsWith('https://vercel.com/new/clone')) as string);
  const asked = (url.searchParams.get('env') ?? '').split(',');
  assert.deepEqual(asked, ['SENT_DM_API_KEY', 'OPERATOR_PASSWORD', 'SESSION_SECRET', 'SECRETS_KEY', 'SENT_SANDBOX']);
  assert.ok(!asked.includes('SENT_DM_WEBHOOK_SECRET'), 'the webhook secret exists only after the first deploy');
  assert.ok(!asked.includes('DATABASE_URL'), 'the Neon integration provides the database address');
  const source = read('src/config.ts');
  for (const key of asked) assert.ok(source.includes(`'${key}'`), key);
  assert.match(source, /POSTGRES_URL/);
  assert.deepEqual(JSON.parse(url.searchParams.get('stores') ?? '[]'), [{ type: 'integration', integrationSlug: 'neon', productSlug: 'neon' }]);
  assert.ok((url.searchParams.get('envDescription') ?? '').length > 40);
});

test('the env link of the Vercel button points at a heading that exists', () => {
  const url = new URL(hrefs.find((href) => href.startsWith('https://vercel.com/new/clone')) as string);
  const link = new URL(url.searchParams.get('envLink') as string);
  assert.equal(link.origin + link.pathname, `${REPOSITORY}/blob/main/docs/going-live.md`);
  assert.match(read('docs/going-live.md'), new RegExp(`^### ${link.hash.slice(1)}$`, 'im'));
});

test('the README says the sandbox default, Auto Charge and the cost, and the limits file says that nothing was clicked or deployed on Render', () => {
  assert.match(readme, /SENT_SANDBOX` is `true` in the Render blueprint/);
  assert.match(readme, /Auto Charge/);
  assert.match(readme, /BUSINESS_034/);
  assert.match(readme, /not a free tier/i);
  assert.match(readme, /deploy from its default branch/);
  assert.match(read('docs/limitations.md'), /buttons have not been clicked, and no Render service was created/);
});
