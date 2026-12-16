import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

// npm run simulate: places simulated calls through the offline mock of Sent while the demo or `npm run mock:sent` is running.
// The mock plays the part of the Sent voice gateway: it asks the app about the call with a signed question, or hands it to the
// tenant's agent, and posts the signed call webhooks. Nothing is dialed.

export const USAGE = `Usage:
  npm run simulate -- state
  npm run simulate -- call <number> [--peer <number>] [--outbound] [--duration <ms>] [--duplicate] [--count <n>]

  state          Lists the numbers, agents and live calls the mock holds.
  call           Places a simulated call to one of the voice numbers listed by "state".
  --peer         The other party. For an inbound call the caller, for an outbound call the dialed number. Leave it out for a hidden caller.
  --outbound     A call the tenant's app places, instead of a call to the tenant's number.
  --duration     How long the call lasts, default 5000 milliseconds.
  --duplicate    Delivers every webhook of the call twice, as a retry would.
  --count        Places this many calls at once, to try the concurrent call limit. Default 1.
  --mock         Address of the mock, default http://127.0.0.1:4010 or MOCK_SENT_URL.`;

export interface RunDeps {
  fetch?: typeof fetch;
  log?: (line: string) => void;
  error?: (line: string) => void;
}

const FLAGS = {
  peer: { type: 'string' },
  outbound: { type: 'boolean' },
  duration: { type: 'string' },
  duplicate: { type: 'boolean' },
  count: { type: 'string' },
  mock: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

export async function run(argv: string[], env: Record<string, string | undefined>, deps: RunDeps = {}): Promise<number> {
  const log = deps.log ?? console.log;
  const error = deps.error ?? console.error;
  const request = deps.fetch ?? fetch;
  let parsed: ReturnType<typeof parseArgs<{ options: typeof FLAGS; allowPositionals: true }>>;
  try {
    parsed = parseArgs({ args: argv, options: FLAGS, allowPositionals: true });
  } catch (err) {
    error(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return 1;
  }
  const { values, positionals } = parsed;
  const [command, number] = positionals;
  if (values.help || !command) {
    log(USAGE);
    return values.help ? 0 : 1;
  }
  const mock = (values.mock ?? env.MOCK_SENT_URL ?? 'http://127.0.0.1:4010').replace(/\/+$/, '');
  try {
    if (command === 'state') {
      const state = await (await request(`${mock}/__mock/state`)).json();
      log(JSON.stringify(state, null, 2));
      return 0;
    }
    if (command === 'call' && number) {
      const duration = Number(values.duration ?? 5000);
      const count = Number(values.count ?? 1);
      if (!Number.isInteger(duration) || duration < 0 || !Number.isInteger(count) || count < 1 || count > 100) {
        error('--duration must be a whole number of milliseconds and --count a whole number from 1 to 100.');
        return 1;
      }
      const body = JSON.stringify({ number, peer: values.peer ?? null, direction: values.outbound ? 'outbound' : 'inbound', durationMs: duration, duplicate: values.duplicate === true });
      const results = await Promise.all(
        Array.from({ length: count }, async () => (await request(`${mock}/__mock/calls`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })).json() as Promise<Record<string, unknown>>),
      );
      for (const result of results) log(JSON.stringify(result));
      return results.some((result) => typeof result.error === 'string') ? 1 : 0;
    }
  } catch (err) {
    error(`Could not reach the mock at ${mock}. Is "npm run demo" or "npm run mock:sent" running? ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  error(USAGE);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await run(process.argv.slice(2), process.env));
}
