import type { Config } from './config';
import { countryOf, maskNumber } from './countries';
import { HttpError, json, readBytes } from './http';
import type { LiveSync } from './live-sync';
import { type Address, decide, peerOf, type RejectReason, staleAfterSeconds, type TenantLimits } from './policy';
import { type SecretBox, secretContext } from './secrets';
import { callbackHeaders, verifySignature } from './signature';
import { type Admission, DuplicateError, type Store, type TenantRow } from './store';

// The voice callback. Sent POSTs a signed question here when a call arrives on a tenant's number or a user of the tenant's app
// places a call, and follows the answer. The questions and answers use camelCase. Sent waits 2.5 seconds per attempt, so
// nothing in this file makes a network request: the decision comes from the database alone.

const UNAUTHORIZED = { error: 'Invalid signature' };

export const limitsOf = (tenant: TenantRow): TenantLimits => ({
  maxConcurrentCalls: tenant.maxConcurrentCalls,
  allowedCountries: tenant.allowedCountries,
  maxCallSeconds: tenant.maxCallSeconds,
});

const asRecord = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

interface Question {
  type: string;
  version: string;
  callId: string;
  number: string;
  direction: 'inbound' | 'outbound' | null;
  from: Address | undefined;
  to: Address | undefined;
  test: boolean;
}

function readQuestion(raw: Buffer): Question | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    return null;
  }
  const q = asRecord(parsed);
  if (typeof q.number !== 'string' || typeof q.callId !== 'string' || typeof q.type !== 'string') return null;
  return {
    type: q.type,
    version: String(q.version ?? ''),
    callId: q.callId,
    number: q.number,
    direction: q.direction === 'inbound' || q.direction === 'outbound' ? q.direction : null,
    from: q.from === undefined ? undefined : asRecord(q.from),
    to: q.to === undefined ? undefined : asRecord(q.to),
    test: q.test === true,
  };
}

const REJECT_SENT_REASON: Record<RejectReason, 'busy' | 'declined'> = { suspended: 'declined', unsupported: 'declined', country_not_allowed: 'declined', concurrent_limit: 'busy' };

export const rejectAnswer = (reason: RejectReason) => ({ action: { action: 'reject', reason: REJECT_SENT_REASON[reason] } });

// Where an admitted call goes. An inbound call rings the tenant's desk. A call the tenant's app places connects to what it dialed.
// null when the tenant has no route for this call, which the decision treats as unsupported.
export function routeAnswer(tenant: Pick<TenantRow, 'forwardNumber'>, question: Pick<Question, 'direction' | 'to'>): Record<string, unknown> | null {
  if (question.direction === 'inbound') {
    return tenant.forwardNumber ? { action: { action: 'connectToNumber', number: tenant.forwardNumber, dialTimeoutSeconds: 30 } } : null;
  }
  const to = question.to;
  if (to?.kind === 'number' && typeof to.number === 'string') return { action: { action: 'connectToNumber', number: to.number } };
  if (to?.kind === 'user' && typeof to.identity === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(to.identity)) return { action: { action: 'connectToUser', identity: to.identity } };
  return null;
}

export interface CallbackDeps {
  store: Store;
  secretBox: SecretBox;
  config: Pick<Config, 'sandbox'>;
  // Reads Sent's calls when a question would reach the tenant's limit. Left out, the local count stands alone.
  liveSync?: LiveSync;
  now: () => number;
}

// Thrown from the decision when a call would be turned away at the limit, to leave the transaction before it writes anything.
class AtTheLimit extends Error {}

export function createCallback(deps: CallbackDeps): (req: Request) => Promise<Response> {
  const { store, secretBox, liveSync, now } = deps;

  return async (req) => {
    // The clock of the decision time is real elapsed time, not the injected `now`, which a test moves by hand.
    const started = performance.now();
    let raw: Buffer;
    try {
      raw = await readBytes(req);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      throw err;
    }
    const question = readQuestion(raw);
    if (!question) return json({ error: 'The body is not a call question.' }, 400);

    // The number names the tenant, and the tenant's own secret has to sign the question. An unknown number and a wrong
    // signature get the same answer, so nobody can find out which numbers are served here.
    const tenant = await store.getTenantByNumber(question.number);
    const sealed = tenant?.callbackSecret;
    const secret = tenant && sealed ? secretBox.open(sealed, secretContext(tenant)) : null;
    const headers = callbackHeaders(req.headers);
    if (!tenant || !secret || !headers || !verifySignature(raw, headers, secret, now() / 1000)) return json(UNAUTHORIZED, 401);

    if (question.version !== '1') return json({ error: 'This app answers contract version 1 only.' }, 400);
    // The app plays no menus. A keypress question ends the call.
    if (question.type === 'call.input') return json({ action: { action: 'hangup' } });
    if (question.type !== 'call.request' || !question.direction) return json({ error: 'Unknown question.' }, 400);

    const peer = peerOf(question.direction, question.from, question.to);
    const route = routeAnswer(tenant, question);
    const limits = limitsOf(tenant);
    const verdict = (live: number) => {
      const result = decide({ suspended: tenant.suspended, limits, peer, live, supported: route !== null });
      return result.admit ? ({ admit: true } as const) : ({ admit: false, reason: result.reason } as const);
    };

    // The test question from POST /v3/channels/voice/{number}/test is decided the same way and recorded nowhere.
    if (question.test) {
      const decision = verdict(await store.countLive(tenant.id, new Date(now()), staleAfterSeconds(limits)));
      return json(decision.admit && route ? route : rejectAnswer(decision.admit ? 'unsupported' : decision.reason));
    }

    const peerNumber = peer.kind === 'number' ? peer.number : null;
    const direction = question.direction;
    const admit = (canRead: boolean) =>
      store.admitCall(
        {
          tenantId: tenant.id,
          callId: question.callId,
          number: tenant.number ?? question.number,
          direction,
          peerCountry: peerNumber ? countryOf(peerNumber) : null,
          peerMasked: peerNumber ? maskNumber(peerNumber) || null : null,
          now: new Date(now()),
          staleAfterSeconds: staleAfterSeconds(limits),
        },
        // At the limit, and only then, stop before anything is written, ask Sent which of the live calls have ended, and decide again.
        // The decision is still made under the tenant's lock, so two questions at the limit never both get the last slot.
        (live) => {
          const result = verdict(live);
          if (canRead && !result.admit && result.reason === 'concurrent_limit') throw new AtTheLimit();
          return result;
        },
      );
    try {
      let admission: Admission;
      try {
        admission = await admit(liveSync !== undefined);
      } catch (err) {
        if (!(err instanceof AtTheLimit) || !liveSync) throw err;
        await liveSync.refresh(tenant);
        admission = await admit(false);
      }
      // How long the decision took, including the read of Sent's calls at the limit. Nothing but the number is stored, and a failure to
      // store it never changes the answer: the call has been decided.
      await store.recordDecisionMs(tenant.id, question.callId, performance.now() - started).catch(() => undefined);
      if (admission.call.decision === 'admitted' && route) return json(route);
      return json(rejectAnswer(admission.call.decisionReason ?? 'unsupported'));
    } catch (err) {
      // A 4xx is a refusal that Sent does not retry. This one is: the call id belongs to another tenant.
      if (err instanceof DuplicateError) return json({ error: 'This call id belongs to another tenant.' }, 409);
      throw err;
    }
  };
}
