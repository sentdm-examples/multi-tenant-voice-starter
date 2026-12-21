import type { TenantList } from '../lib/client/types';
import { DEMO_CALLS, DEMO_TENANTS } from './demo-data';

// Drives the running demo through the app's own HTTP API and the mock's control route, the way an operator and Sent would:
// it signs in, creates the three demo tenants, then places the simulated calls. Nothing here touches the database directly.

export interface TrafficDeps {
  fetch: typeof fetch;
  appUrl: string;
  mockUrl: string;
  operatorPassword: string;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
}

export interface TrafficResult {
  lines: string[];
  tenants: TenantList['tenants'];
}

// The first request of a development server compiles the route, which can take a while.
const SLOW = 90_000;

async function json<T>(deps: TrafficDeps, url: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const response = await deps.fetch(url, { ...init, signal: AbortSignal.timeout(SLOW) });
  return { status: response.status, body: (await response.json()) as T };
}

export async function runDemoTraffic(deps: TrafficDeps): Promise<TrafficResult> {
  const login = await deps.fetch(`${deps.appUrl}/api/operator/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: deps.operatorPassword }), signal: AbortSignal.timeout(SLOW) });
  const cookie = login.headers.get('set-cookie')?.split(';')[0];
  if (!login.ok || !cookie) throw new Error(`The operator sign in failed with ${login.status}.`);
  const headers = { 'content-type': 'application/json', cookie };

  const numbers = new Map<string, string>();
  for (const demo of DEMO_TENANTS) {
    deps.log(`Creating the tenant ${demo.input.name}.`);
    const created = await json<{ tenant?: { id: string; number: string | null }; error?: string }>(deps, `${deps.appUrl}/api/operator/tenants`, { method: 'POST', headers, body: JSON.stringify(demo.input) });
    if (created.status !== 201 || !created.body.tenant?.number) throw new Error(`Creating ${demo.input.name} failed: ${created.body.error ?? created.status}`);
    numbers.set(demo.input.name, created.body.tenant.number);
    // Sent moves a number to an agent on its own clock. A refresh reads where calls go now.
    await json(deps, `${deps.appUrl}/api/operator/tenants/${created.body.tenant.id}/refresh`, { method: 'POST', headers, body: '{}' });
  }

  const lines: string[] = [];
  for (const call of DEMO_CALLS) {
    const number = numbers.get(call.tenant);
    if (!number) continue;
    const placed = await json<{ outcome?: string; reason?: string; peerCountry?: string | null }>(deps, `${deps.mockUrl}/__mock/calls`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ number, peer: call.peer, direction: call.direction ?? 'inbound', durationMs: call.durationMs, duplicate: call.duplicate === true }),
    });
    const where = placed.body.peerCountry ? ` (${placed.body.peerCountry})` : '';
    lines.push(`${call.tenant.padEnd(20)} ${call.label}${where}: ${describeOutcome(placed.body.outcome, placed.body.reason)}`);
  }
  // The call webhooks of the calls that were turned away arrive at once. The long calls end later.
  await deps.sleep(1500);
  const list = await json<TenantList>(deps, `${deps.appUrl}/api/operator/tenants`, { headers });
  return { lines, tenants: list.body.tenants };
}

function describeOutcome(outcome: string | undefined, reason: string | undefined): string {
  switch (outcome) {
    case 'agent':
      return 'taken by the agent';
    case 'connected':
      return 'answered by this app and rung through to the desk';
    case 'agent_busy':
      return 'turned away by Sent, agent_busy';
    case 'rejected':
      return reason === 'busy' ? 'turned away by this app, busy (limit reached)' : 'turned away by this app, declined';
    default:
      return outcome ?? 'no answer';
  }
}
