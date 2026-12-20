import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { callbackUrlFor, ConfigError, configWarnings, loadConfig, webhookUrlFor } from '../src/config';

const GOOD = {
  SENT_DM_API_KEY: 'sk_test_key',
  OPERATOR_PASSWORD: 'a-long-operator-passphrase',
  SESSION_SECRET: 'x'.repeat(40),
  SECRETS_KEY: 'y'.repeat(40),
};

const load = (extra: Record<string, string | undefined> = {}) => loadConfig({ ...GOOD, ...extra });
const problems = (extra: Record<string, string | undefined> = {}): string[] => {
  try {
    load(extra);
  } catch (err) {
    if (err instanceof ConfigError) return err.problems;
    throw err;
  }
  return [];
};

describe('defaults', () => {
  test('a minimal environment loads with the documented defaults', () => {
    const config = load();
    assert.equal(config.port, 3000);
    assert.equal(config.sandbox, false);
    assert.equal(config.defaultMaxConcurrentCalls, 5);
    assert.deepEqual(config.defaultAllowedCountries, ['US']);
    assert.equal(config.defaultMaxCallSeconds, 3600);
    assert.equal(config.accountCallCap, 50);
    assert.equal(config.platformName, 'Northwind Voice');
    assert.equal(config.databasePath, './data/platform.db');
    assert.equal(config.publicBaseUrl, '');
    assert.deepEqual(config.webhookSecrets, []);
  });

  test('only the text true turns sandbox mode on', () => {
    assert.equal(load({ SENT_SANDBOX: 'true' }).sandbox, true);
    for (const value of ['TRUE', '1', 'yes', 'false', '']) assert.equal(load({ SENT_SANDBOX: value }).sandbox, false, value);
  });
});

describe('required settings', () => {
  test('every missing secret is reported in one error', () => {
    const list = problems({ SENT_DM_API_KEY: '', OPERATOR_PASSWORD: '', SESSION_SECRET: '', SECRETS_KEY: '' });
    assert.equal(list.length, 4);
    for (const name of ['SENT_DM_API_KEY', 'OPERATOR_PASSWORD', 'SESSION_SECRET', 'SECRETS_KEY']) assert.ok(list.some((p) => p.startsWith(name)), name);
  });

  test('short secrets and example values are refused', () => {
    assert.ok(problems({ OPERATOR_PASSWORD: 'short' }).some((p) => /at least 8/.test(p)));
    assert.ok(problems({ SESSION_SECRET: 'short' }).some((p) => /at least 32/.test(p)));
    assert.ok(problems({ SECRETS_KEY: 'short' }).some((p) => /SECRETS_KEY must be at least 32/.test(p)));
    assert.ok(problems({ OPERATOR_PASSWORD: 'change-me-before-first-use' }).some((p) => /example value/.test(p)));
    assert.ok(problems({ SESSION_SECRET: `change-me-${'x'.repeat(40)}` }).some((p) => /example value/.test(p)));
    assert.ok(problems({ SECRETS_KEY: `change-me-${'x'.repeat(40)}` }).some((p) => /SECRETS_KEY is still the example value/.test(p)));
  });
});

describe('call limits', () => {
  test('defaults can be changed within their ranges', () => {
    const config = load({ DEFAULT_MAX_CONCURRENT_CALLS: '12', DEFAULT_MAX_CALL_SECONDS: '600', ACCOUNT_CALL_CAP: '200' });
    assert.equal(config.defaultMaxConcurrentCalls, 12);
    assert.equal(config.defaultMaxCallSeconds, 600);
    assert.equal(config.accountCallCap, 200);
  });

  test('the setup window for a call that has not been answered defaults to 120 seconds and can be changed', () => {
    assert.equal(load({}).callSetupSeconds, 120);
    assert.equal(load({ CALL_SETUP_SECONDS: '300' }).callSetupSeconds, 300);
    for (const value of ['29', '3601', 'soon', '60.5']) assert.ok(problems({ CALL_SETUP_SECONDS: value }).some((p) => p.startsWith('CALL_SETUP_SECONDS')), value);
  });

  test('values outside the ranges or that are not whole numbers are refused', () => {
    for (const [name, value] of [['DEFAULT_MAX_CONCURRENT_CALLS', '0'], ['DEFAULT_MAX_CONCURRENT_CALLS', '2.5'], ['DEFAULT_MAX_CALL_SECONDS', '59'], ['DEFAULT_MAX_CALL_SECONDS', '14401'], ['ACCOUNT_CALL_CAP', '0'], ['ACCOUNT_CALL_CAP', 'many'], ['PORT', '70000']] as const) {
      assert.ok(problems({ [name]: value }).some((p) => p.startsWith(name)), `${name}=${value}`);
    }
  });

  test('the default country list is a list of codes, or ALL for every country', () => {
    assert.deepEqual(load({ DEFAULT_ALLOWED_COUNTRIES: 'us, ca' }).defaultAllowedCountries, ['US', 'CA']);
    assert.equal(load({ DEFAULT_ALLOWED_COUNTRIES: 'all' }).defaultAllowedCountries, null);
    for (const bad of ['USA', 'US,ZZ', ',']) assert.ok(problems({ DEFAULT_ALLOWED_COUNTRIES: bad }).some((p) => p.startsWith('DEFAULT_ALLOWED_COUNTRIES')), bad);
  });
});

describe('addresses', () => {
  test('PUBLIC_BASE_URL is https without credentials, query or fragment, and drops a trailing slash', () => {
    assert.equal(load({ PUBLIC_BASE_URL: 'https://voice.example.com/' }).publicBaseUrl, 'https://voice.example.com');
    assert.equal(load({ PUBLIC_BASE_URL: 'https://voice.example.com/app/' }).publicBaseUrl, 'https://voice.example.com/app');
    assert.equal(load({ PUBLIC_BASE_URL: 'http://localhost:3000' }).publicBaseUrl, 'http://localhost:3000');
    for (const bad of ['http://voice.example.com', 'voice.example.com', 'https://u:p@voice.example.com', 'https://voice.example.com?x=1', 'https://voice.example.com#x', 'ftp://voice.example.com']) {
      assert.ok(problems({ PUBLIC_BASE_URL: bad }).some((p) => p.startsWith('PUBLIC_BASE_URL')), bad);
    }
  });

  test('the callback and webhook addresses hang off it', () => {
    assert.equal(callbackUrlFor('https://voice.example.com'), 'https://voice.example.com/voice/callback');
    assert.equal(webhookUrlFor('https://voice.example.com'), 'https://voice.example.com/webhooks/sent');
  });

  test('DATABASE_URL must be a Postgres address, and POSTGRES_URL is the fallback', () => {
    assert.ok(problems({ DATABASE_URL: 'mysql://x' }).some((p) => p.startsWith('DATABASE_URL')));
    assert.equal(load({ POSTGRES_URL: 'postgres://u:p@h/db' }).databaseUrl, 'postgres://u:p@h/db');
    assert.equal(load({ DATABASE_URL: 'postgresql://a/b', POSTGRES_URL: 'postgres://c/d' }).databaseUrl, 'postgresql://a/b');
  });

  test('on Vercel a Postgres address is required', () => {
    assert.ok(problems({ VERCEL: '1' }).some((p) => /Vercel does not keep files/.test(p)));
    assert.deepEqual(problems({ VERCEL: '1', DATABASE_URL: 'postgres://u:p@h/db' }), []);
  });

  test('on Vercel the production address of the project is the public address unless PUBLIC_BASE_URL is set', () => {
    const base = { VERCEL: '1', DATABASE_URL: 'postgres://u:p@h/db' };
    assert.equal(load({ ...base, VERCEL_PROJECT_PRODUCTION_URL: 'voice-demo.vercel.app' }).publicBaseUrl, 'https://voice-demo.vercel.app');
    assert.equal(load({ ...base, VERCEL_PROJECT_PRODUCTION_URL: 'voice-demo.vercel.app', PUBLIC_BASE_URL: 'https://voice.example.com' }).publicBaseUrl, 'https://voice.example.com');
    assert.equal(load(base).publicBaseUrl, '');
    assert.ok(problems({ ...base, VERCEL_PROJECT_PRODUCTION_URL: 'not a host/with space' }).some((p) => p.startsWith('PUBLIC_BASE_URL')));
  });

  test('on Render the onrender.com address of the service is the public address unless PUBLIC_BASE_URL is set', () => {
    const base = { RENDER: 'true', DATABASE_URL: 'postgres://u:p@h/db' };
    assert.equal(load({ ...base, RENDER_EXTERNAL_URL: 'https://voice-demo.onrender.com' }).publicBaseUrl, 'https://voice-demo.onrender.com');
    assert.equal(load({ ...base, RENDER_EXTERNAL_URL: 'https://voice-demo.onrender.com/' }).publicBaseUrl, 'https://voice-demo.onrender.com');
    assert.equal(load({ ...base, RENDER_EXTERNAL_URL: 'https://voice-demo.onrender.com', PUBLIC_BASE_URL: 'https://voice.example.com' }).publicBaseUrl, 'https://voice.example.com');
    assert.equal(load({ ...base, RENDER_EXTERNAL_URL: 'https://voice-demo.onrender.com', PUBLIC_BASE_URL: '' }).publicBaseUrl, 'https://voice-demo.onrender.com');
    assert.equal(load(base).publicBaseUrl, '');
    assert.ok(problems({ ...base, RENDER_EXTERNAL_URL: 'http://voice-demo.onrender.com' }).some((p) => p.startsWith('PUBLIC_BASE_URL')));
  });

  test('Vercel is read before Render when both are set, and neither beats PUBLIC_BASE_URL', () => {
    const both = { VERCEL: '1', DATABASE_URL: 'postgres://u:p@h/db', VERCEL_PROJECT_PRODUCTION_URL: 'voice-demo.vercel.app', RENDER_EXTERNAL_URL: 'https://voice-demo.onrender.com' };
    assert.equal(load(both).publicBaseUrl, 'https://voice-demo.vercel.app');
    assert.equal(load({ ...both, PUBLIC_BASE_URL: 'https://voice.example.com' }).publicBaseUrl, 'https://voice.example.com');
  });

  test('the Postgres pool is small on Vercel, where every instance holds its own, and can be set', () => {
    assert.equal(load({}).databasePoolMax, 5);
    assert.equal(load({ VERCEL: '1', DATABASE_URL: 'postgres://u:p@h/db' }).databasePoolMax, 3);
    assert.equal(load({ DATABASE_POOL_MAX: '8' }).databasePoolMax, 8);
    assert.ok(problems({ DATABASE_POOL_MAX: '0' }).some((p) => p.startsWith('DATABASE_POOL_MAX')));
    assert.ok(problems({ DATABASE_POOL_MAX: 'many' }).some((p) => p.startsWith('DATABASE_POOL_MAX')));
  });

  test('TRUST_PROXY reads a count, a flag or a text', () => {
    assert.equal(load({ TRUST_PROXY: '1' }).trustProxy, 1);
    assert.equal(load({ TRUST_PROXY: 'true' }).trustProxy, true);
    assert.equal(load({ TRUST_PROXY: '' }).trustProxy, false);
    assert.equal(load({ TRUST_PROXY: 'false' }).trustProxy, false);
  });
});

describe('webhook secrets and warnings', () => {
  test('several secrets are accepted for a rotation, separated by commas', () => {
    assert.deepEqual(load({ SENT_DM_WEBHOOK_SECRET: 'whsec_a, whsec_b ,' }).webhookSecrets, ['whsec_a', 'whsec_b']);
  });

  test('warnings name what is missing without stopping the app', () => {
    const warnings = configWarnings(load({ OPERATOR_PASSWORD: 'twelve-chars' }));
    assert.ok(warnings.some((w) => w.includes('SENT_DM_WEBHOOK_SECRET')));
    assert.ok(warnings.some((w) => w.includes('PUBLIC_BASE_URL')));
    const none = configWarnings(load({ SENT_DM_WEBHOOK_SECRET: 'whsec_a', PUBLIC_BASE_URL: 'https://voice.example.com' }));
    assert.deepEqual(none, []);
    assert.ok(configWarnings(load({ OPERATOR_PASSWORD: 'eight888', SENT_DM_WEBHOOK_SECRET: 'whsec_a', PUBLIC_BASE_URL: 'https://v.example.com' })).some((w) => /shorter than 12/.test(w)));
  });

  test('the platform name is limited to 60 characters', () => {
    assert.ok(problems({ PLATFORM_NAME: 'x'.repeat(61) }).some((p) => p.startsWith('PLATFORM_NAME')));
    assert.equal(load({ PLATFORM_NAME: 'Acorn Voice' }).platformName, 'Acorn Voice');
  });
});
