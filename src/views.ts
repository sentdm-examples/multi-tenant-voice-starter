import type { CallView, Check, TenantDetail, TenantStatus, TenantSummary, UsageView } from '../lib/client/types';
import { limitsOf } from './callback';
import { countsAsLive, type LiveRule, staleAfterSeconds } from './policy';
import { callbackUrlFor, type Config } from './config';
import { explainCallFailure } from './errors';
import type { CallRow, TenantRow, TenantUsage } from './store';

const REJECTIONS: Record<string, string> = {
  concurrent_limit: 'Turned away at the concurrent call limit. The calls using the slots are marked as counting in this table.',
  country_not_allowed: "Turned away: the other party's country is not in the allowed list.",
  suspended: 'Turned away: the tenant is suspended.',
  unsupported: 'Turned away: this app has no route for this call.',
};

export function buildChecks(tenant: TenantRow): Check[] {
  const checks: Check[] = [];
  checks.push(
    tenant.profileId
      ? { key: 'profile', label: 'Sender profile', state: 'done', detail: 'Every voice request for this tenant carries its profile id.' }
      : { key: 'profile', label: 'Sender profile', state: 'pending', detail: 'Not created yet.' },
  );
  if (tenant.routing === 'agent') {
    checks.push(
      tenant.agentId
        ? { key: 'agent', label: 'Voice agent', state: 'done', detail: 'The tenant has its own agent, so its limits are its own.' }
        : { key: 'agent', label: 'Voice agent', state: 'pending', detail: 'Not created yet.' },
    );
  }
  if (!tenant.number) checks.push({ key: 'number', label: 'Voice number', state: 'pending', detail: 'No number yet.' });
  else if (tenant.numberStatus === 'INACTIVE') checks.push({ key: 'number', label: 'Voice number', state: 'blocked', detail: `${tenant.number} is turned off, so it takes no calls.` });
  else checks.push({ key: 'number', label: 'Voice number', state: 'done', detail: `${tenant.number} takes calls.` });

  if (tenant.routing === 'agent') {
    if (tenant.routesTo === 'agent') checks.push({ key: 'routing', label: 'Calls reach the agent', state: 'done', detail: 'Sent routes calls to the number to the tenant\'s agent.' });
    else if (tenant.routesTo === 'agent_pending' || !tenant.routesTo) {
      checks.push({ key: 'routing', label: 'Calls reach the agent', state: 'pending', detail: 'Sent is still moving the number to the agent. Calls follow within about an hour.' });
    } else checks.push({ key: 'routing', label: 'Calls reach the agent', state: 'blocked', detail: `Sent routes the number to "${tenant.routesTo}", not to the agent. Retry or bind the agent.` });
  } else if (tenant.routesTo === 'callback') {
    checks.push({ key: 'routing', label: 'Calls reach this app', state: 'done', detail: 'Sent asks this app what to do with each call.' });
  } else if (!tenant.routesTo) checks.push({ key: 'routing', label: 'Calls reach this app', state: 'pending', detail: 'Not known yet.' });
  else checks.push({ key: 'routing', label: 'Calls reach this app', state: 'blocked', detail: `Sent routes the number to "${tenant.routesTo}", not to the callback.` });

  if (tenant.routing === 'callback') {
    checks.push({ key: 'limits', label: 'Limits', state: 'done', detail: 'This app enforces them on every call question.' });
  } else if (tenant.limitsError) checks.push({ key: 'limits', label: 'Limits', state: 'blocked', detail: tenant.limitsError });
  else if (tenant.limitsSyncedAt) checks.push({ key: 'limits', label: 'Limits', state: 'done', detail: 'Sent holds these limits on the agent.' });
  else checks.push({ key: 'limits', label: 'Limits', state: 'pending', detail: 'Not written to the agent yet.' });

  checks.push(
    tenant.callbackSecret
      ? { key: 'secret', label: 'Callback secret', state: 'done', detail: 'Stored encrypted. Call questions for this number are checked with it.' }
      : { key: 'secret', label: 'Callback secret', state: 'pending', detail: 'Sent returns it when the number is turned on.' },
  );
  return checks;
}

export function statusOf(tenant: TenantRow, _config?: unknown): { status: TenantStatus; detail: string } {
  if (tenant.status === 'failed') return { status: 'failed', detail: tenant.failureReason ?? 'Setup failed.' };
  if (tenant.suspended) return { status: 'needs_attention', detail: 'Suspended. Calls are turned away.' };
  const checks = buildChecks(tenant);
  const blocked = checks.find((check) => check.state === 'blocked');
  if (blocked) return { status: 'needs_attention', detail: blocked.detail };
  const pending = checks.find((check) => check.state === 'pending');
  if (pending) return { status: 'provisioning', detail: `${pending.label}: ${pending.detail}` };
  return { status: 'ready', detail: 'Takes calls.' };
}

export const usageView = (usage: TenantUsage): UsageView => ({
  calls: usage.calls,
  completed: usage.completed,
  failed: usage.failed,
  rejected: usage.rejected,
  limitHits: usage.limitHits,
  accountCapHits: usage.accountCapHits,
  minutes: Math.round(usage.seconds / 6) / 10,
  price: usage.price,
});

export function buildSummary(tenant: TenantRow, extra: { usage: TenantUsage; live: number }): TenantSummary {
  const { status, detail } = statusOf(tenant);
  const agent = tenant.routing === 'agent' && tenant.agentId !== null;
  return {
    id: tenant.id,
    name: tenant.name,
    status,
    statusDetail: detail,
    routing: tenant.routing,
    billing: tenant.billing,
    suspended: tenant.suspended,
    profileId: tenant.profileId,
    agentId: tenant.agentId,
    number: tenant.number,
    numberStatus: tenant.numberStatus,
    routesTo: tenant.routesTo,
    forwardNumber: tenant.forwardNumber,
    limits: limitsOf(tenant),
    enforcedBy: agent ? 'sent_and_app' : 'app',
    limitsInSync: agent ? tenant.limitsSyncedAt !== null && tenant.limitsError === null : true,
    limitsError: tenant.limitsError,
    live: extra.live,
    usage30d: usageView(extra.usage),
    createdAt: tenant.createdAt,
  };
}

export const liveRuleOf = (tenant: Pick<TenantRow, 'maxCallSeconds'>, config: Pick<Config, 'callSetupSeconds'>): LiveRule => ({
  staleAfterSeconds: staleAfterSeconds(tenant),
  setupSeconds: config.callSetupSeconds,
});

// Why a call that has not ended does or does not use a slot, in the words of the console.
function liveNote(call: CallRow, counts: boolean, rule: LiveRule): string | null {
  if (call.status !== 'initiated' && call.status !== 'answered') return null;
  if (counts) return call.status === 'initiated' ? `Counts against the limit. It stops counting if nothing is heard from it within ${rule.setupSeconds} seconds.` : 'Counts against the limit until it ends.';
  return call.status === 'initiated'
    ? `No longer counts against the limit: still initiated, with nothing heard from it for more than ${rule.setupSeconds} seconds. Reconcile calls reads it from Sent.`
    : 'No longer counts against the limit: nothing was heard from it for longer than the longest call plus five minutes.';
}

export function callView(call: CallRow, now: number, rule: LiveRule): CallView {
  const counts = countsAsLive(call, now, rule);
  return {
    id: call.id,
    direction: call.direction,
    mode: call.mode,
    peerCountry: call.peerCountry,
    peerMasked: call.peerMasked,
    status: call.status,
    outcome: (call.decisionReason && REJECTIONS[call.decisionReason]) || explainCallFailure(call.failureReason),
    decision: call.decision,
    decisionReason: call.decisionReason,
    failureReason: call.failureReason,
    agentConnected: call.agentConnected,
    durationSeconds: call.durationSeconds,
    price: call.price,
    startedAt: call.startedAt,
    endedAt: call.endedAt,
    countsAsLive: counts,
    liveNote: liveNote(call, counts, rule),
  };
}

export function buildDetail(tenant: TenantRow, extra: { calls: CallRow[]; usage: TenantUsage; live: number; config: Pick<Config, 'publicBaseUrl' | 'callSetupSeconds'>; now: number }): TenantDetail {
  return {
    ...buildSummary(tenant, extra),
    greeting: tenant.greeting,
    websocketUrl: tenant.websocketUrl,
    areaCode: tenant.areaCode,
    callbackUrl: extra.config.publicBaseUrl ? callbackUrlFor(extra.config.publicBaseUrl) : null,
    failureReason: tenant.failureReason,
    checks: buildChecks(tenant),
    calls: extra.calls.map((call) => callView(call, extra.now, liveRuleOf(tenant, extra.config))),
    updatedAt: tenant.updatedAt,
  };
}
