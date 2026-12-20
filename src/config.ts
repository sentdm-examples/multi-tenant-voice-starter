import { normalizeCountries } from './countries';
import { CALL_SETUP_SECONDS } from './policy';

const PLACEHOLDER_PREFIX = 'change-me';

export interface Config {
  port: number;
  sentApiKeySet: boolean;
  // Every signing secret that may sign a webhook. More than one while a secret is being rotated.
  webhookSecrets: string[];
  sandbox: boolean;
  operatorPassword: string;
  sessionSecret: string;
  // Encrypts each number's callback secret before it is stored.
  secretsKey: string;
  platformName: string;
  databasePath: string;
  databaseUrl: string;
  // Connections one process keeps to Postgres. A serverless function is one process per instance, so the default there is small.
  databasePoolMax: number;
  trustProxy: boolean | number | string;
  // The public address of this app, https, without a trailing slash. Empty when unset.
  publicBaseUrl: string;
  // What a new tenant starts with. The operator can change each value per tenant.
  defaultMaxConcurrentCalls: number;
  // null means every country.
  defaultAllowedCountries: string[] | null;
  defaultMaxCallSeconds: number;
  // The concurrent call cap of the whole Sent account. Sent's own default is 50. Used to warn when the tenant limits add up to more.
  accountCallCap: number;
  // How long a call may stay initiated, with no event, and still count against a tenant's concurrent call limit.
  callSetupSeconds: number;
}

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join('\n'));
  }
}

export const MIN_CALL_SECONDS = 60;
export const MIN_CALL_SETUP_SECONDS = 30;
export const MAX_CALL_SETUP_SECONDS = 3600;
export const MAX_CALL_SECONDS = 14_400;
const MAX_PLATFORM_NAME = 60;

export const VERCEL_DATABASE_MESSAGE =
  'Cannot start: Vercel does not keep files between requests, so set DATABASE_URL to a Postgres database, for example one from the Vercel Storage tab.';

// Problems that do not stop the app but are worth showing at startup.
export function configWarnings(config: Pick<Config, 'webhookSecrets' | 'operatorPassword' | 'publicBaseUrl'>): string[] {
  const warnings: string[] = [];
  if (config.webhookSecrets.length === 0) warnings.push('SENT_DM_WEBHOOK_SECRET is not set, so webhooks are rejected with 503 until it is.');
  if (!config.publicBaseUrl) warnings.push('PUBLIC_BASE_URL is not set, so new tenants cannot be given a callback URL that Sent can reach.');
  if (config.operatorPassword.length < 12) warnings.push('OPERATOR_PASSWORD is shorter than 12 characters. A longer passphrase is safer.');
  return warnings;
}

const PUBLIC_BASE_URL_HINT =
  'PUBLIC_BASE_URL must be an https:// address such as https://voice.example.com, without credentials, query or fragment. http:// is accepted only for localhost';

function parsePublicBaseUrl(raw: string | undefined, problems: string[]): string {
  if (raw === undefined) return '';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    problems.push(PUBLIC_BASE_URL_HINT);
    return '';
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const schemeOk = url.protocol === 'https:' || (url.protocol === 'http:' && local);
  if (!schemeOk || url.username || url.password || url.search || url.hash) {
    problems.push(PUBLIC_BASE_URL_HINT);
    return '';
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

// The address Sent posts call questions to for every tenant. One URL for all of them: the number in the question picks the tenant.
export const callbackUrlFor = (publicBaseUrl: string): string => `${publicBaseUrl}/voice/callback`;
export const webhookUrlFor = (publicBaseUrl: string): string => `${publicBaseUrl}/webhooks/sent`;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const problems: string[] = [];
  const value = (name: string) => env[name]?.trim() || undefined;

  const required = (name: string, hint: string) => {
    const found = value(name) ?? '';
    if (!found) problems.push(`${name} is not set. ${hint}`);
    return found;
  };

  const integer = (name: string, fallback: number, min: number, max: number) => {
    const raw = value(name);
    if (raw === undefined) return fallback;
    const parsed = Number(raw);
    if (!/^\d+$/.test(raw) || parsed < min || parsed > max) {
      problems.push(`${name} must be a whole number between ${min} and ${max}, got "${raw}"`);
      return fallback;
    }
    return parsed;
  };

  const sentApiKey = required('SENT_DM_API_KEY', 'Create an organization key at https://app.sent.dm/dashboard/api-keys');
  const operatorPassword = required('OPERATOR_PASSWORD', 'It is the password for the operator sign in, at least 8 characters');
  if (operatorPassword && operatorPassword.length < 8) problems.push('OPERATOR_PASSWORD must be at least 8 characters');
  if (operatorPassword.toLowerCase().startsWith(PLACEHOLDER_PREFIX)) problems.push('OPERATOR_PASSWORD is still the example value from .env.example. Choose your own password');

  const sessionSecret = required('SESSION_SECRET', 'Generate one with: openssl rand -base64 48');
  if (sessionSecret && sessionSecret.length < 32) problems.push('SESSION_SECRET must be at least 32 characters, for example the output of: openssl rand -base64 48');
  if (sessionSecret.toLowerCase().startsWith(PLACEHOLDER_PREFIX)) problems.push('SESSION_SECRET is still the example value from .env.example. Generate one with: openssl rand -base64 48');

  const secretsKey = required('SECRETS_KEY', 'It encrypts the callback secrets in the database. Generate one with: openssl rand -base64 48');
  if (secretsKey && secretsKey.length < 32) problems.push('SECRETS_KEY must be at least 32 characters, for example the output of: openssl rand -base64 48');
  if (secretsKey.toLowerCase().startsWith(PLACEHOLDER_PREFIX)) problems.push('SECRETS_KEY is still the example value from .env.example. Generate one with: openssl rand -base64 48');

  const port = integer('PORT', 3000, 1, 65535);
  const defaultMaxConcurrentCalls = integer('DEFAULT_MAX_CONCURRENT_CALLS', 5, 1, 10_000);
  const defaultMaxCallSeconds = integer('DEFAULT_MAX_CALL_SECONDS', 3600, MIN_CALL_SECONDS, MAX_CALL_SECONDS);
  const accountCallCap = integer('ACCOUNT_CALL_CAP', 50, 1, 100_000);
  const callSetupSeconds = integer('CALL_SETUP_SECONDS', CALL_SETUP_SECONDS, MIN_CALL_SETUP_SECONDS, MAX_CALL_SETUP_SECONDS);

  const platformName = value('PLATFORM_NAME') ?? 'Northwind Voice';
  if (platformName.length > MAX_PLATFORM_NAME) problems.push(`PLATFORM_NAME must be ${MAX_PLATFORM_NAME} characters or fewer`);

  let defaultAllowedCountries: string[] | null = ['US'];
  const rawCountries = value('DEFAULT_ALLOWED_COUNTRIES');
  if (rawCountries !== undefined) {
    if (rawCountries.toUpperCase() === 'ALL') {
      defaultAllowedCountries = null;
    } else {
      const parsed = normalizeCountries(rawCountries);
      if (parsed.ok && parsed.value) defaultAllowedCountries = parsed.value;
      else problems.push(`DEFAULT_ALLOWED_COUNTRIES must be ALL or a comma separated list of two letter country codes such as US,CA, got "${rawCountries}"`);
    }
  }

  const databaseUrl = value('DATABASE_URL') ?? value('POSTGRES_URL') ?? '';
  if (databaseUrl && !/^postgres(ql)?:\/\//.test(databaseUrl)) problems.push('DATABASE_URL must be a Postgres connection string that starts with postgres:// or postgresql://');
  if (env.VERCEL && !databaseUrl) problems.push(VERCEL_DATABASE_MESSAGE);

  // Two hosts know their public address before the app does. Vercel gives the production domain of the project, and Render gives the
  // onrender.com address of the service. A setting of PUBLIC_BASE_URL wins over both, which is how a custom domain is used.
  const vercelAddress = value('VERCEL_PROJECT_PRODUCTION_URL');
  const hostAddress = vercelAddress ? `https://${vercelAddress}` : value('RENDER_EXTERNAL_URL');
  const publicBaseUrl = parsePublicBaseUrl(value('PUBLIC_BASE_URL') ?? hostAddress, problems);
  const databasePoolMax = integer('DATABASE_POOL_MAX', env.VERCEL ? 3 : 5, 1, 50);

  const proxy = value('TRUST_PROXY') ?? '';
  const trustProxy: boolean | number | string = proxy === '' || proxy === 'false' ? false : proxy === 'true' ? true : /^\d+$/.test(proxy) ? Number(proxy) : proxy;

  const webhookSecrets = (value('SENT_DM_WEBHOOK_SECRET') ?? '')
    .split(',')
    .map((secret) => secret.trim())
    .filter((secret) => secret !== '');

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    port,
    sentApiKeySet: sentApiKey !== '',
    webhookSecrets,
    sandbox: value('SENT_SANDBOX') === 'true',
    operatorPassword,
    sessionSecret,
    secretsKey,
    platformName,
    databasePath: value('DATABASE_PATH') ?? './data/platform.db',
    databaseUrl,
    databasePoolMax,
    trustProxy,
    publicBaseUrl,
    defaultMaxConcurrentCalls,
    defaultAllowedCountries,
    defaultMaxCallSeconds,
    accountCallCap,
    callSetupSeconds,
  };
}
