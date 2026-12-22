import SentDm from '@sentdm/sentdm';
import type { ApiErrorBody } from '../lib/client/types';

export interface Explained {
  status: number;
  message: string;
  code?: string;
  requestId?: string;
  fix?: string;
}

interface ErrorBody {
  error?: { code?: string; message?: string; details?: Record<string, string[]> };
  meta?: { request_id?: string };
}

// What to do about the error codes this app can meet while it sets a tenant up. The codes come from Sent's error catalog.
const CODE_FIXES: Record<string, string> = {
  BUSINESS_031:
    'Each tenant has its own voice agent, because limits live on the agent. Sent allows a sender profile a fixed number of agents (20 when this was checked) and this app creates one per tenant. Delete an agent that nobody uses, or ask support@sent.dm for a higher limit.',
  BUSINESS_022:
    'Sent counts only the numbers the tenant\'s own sender profile holds. A profile this app has just created holds none, and the account\'s other numbers do not count. Leave the number empty to be given a new US number, or put the number on the profile at Sent and retry.',
  BUSINESS_028: 'Sent has no number free in that area code. Try another area code, or leave it empty.',
  BUSINESS_027: 'Sent could not set the number up to receive calls, and nothing was written. Retry the tenant.',
  RESOURCE_007: 'Another account already takes calls on this number. Use a number the tenant holds, or leave the number empty to be given a new one.',
  CONFLICT_014: 'A number of the tenant still routes calls to the agent. The app unbinds it first, so retry the delete.',
  CONFLICT_007: 'Sent will not turn off the default line for app calls while other voice numbers are active.',
  AUTH_005: 'The organization is not onboarded. Finish KYC and add a payment method in the Sent dashboard, then try again.',
  BUSINESS_023: 'Sent has no active voice number to test: the number is turned off (a suspended tenant) or the account has none yet. Resume the tenant or finish creating it.',
  BUSINESS_034:
    'Sent will not give this account a new voice number until the account is ready: the answer lists what is missing, for example auto-charge. Turn it on in the Sent dashboard billing settings, then retry the tenant.',
};

// The reasons Sent gives on call.failed, in a sentence for the operator. See the call failure reasons in Sent's error catalog.
const CALL_FAILURES: Record<string, string> = {
  agent_busy: "The tenant's agent already had its maximum concurrent calls. Sent turned the call away at the limit.",
  concurrent_call_limit: "The whole Sent account was at its concurrent call cap, so Sent refused the call before it reached the tenant. Lower the tenants' limits or ask support@sent.dm to raise the cap.",
  agent_unreachable: 'The agent was not connected and no fallback number is set.',
  callback_timeout: 'This app did not answer the call question within 2.5 seconds, or could not be reached. Check PUBLIC_BASE_URL and the server.',
  invalid_answer: 'This app answered the call question with something Sent could not use.',
  callback_not_configured: 'The number has no callback URL and no agent.',
  rejected: 'The call was turned away by this app or by the person dialed.',
  no_answer: 'The person dialed did not pick up.',
  insufficient_balance: 'The balance was at or below zero when the call started.',
  payment_method_missing: 'Sending and calls are paused because the account has no payment method.',
  destination_blocked: 'Sent does not allow calls to that country.',
  lost_track: 'This app lost track of the call. Sent no longer lists it and no end event arrived, so it was closed here.',
};

export const explainCallFailure = (reason: string | null | undefined): string | null => (reason && CALL_FAILURES[reason]) || null;

export function explainCode(code: string | null | undefined): string | null {
  return (code && CODE_FIXES[code]) || null;
}

// Sent answers a change that equals what the agent already holds with 400 VALIDATION_001 "The body changes nothing." (seen live, 2026-12-16).
// The agent is then already as asked, which is not a failure for an app that only wants it so.
export function isNoChange(err: unknown): boolean {
  if (!(err instanceof SentDm.BadRequestError)) return false;
  const body = (err.error ?? {}) as ErrorBody;
  return body.error?.code === 'VALIDATION_001' && /changes nothing/i.test(body.error?.message ?? '');
}

// The reasons Sent gives for refusing a request, as one readable text. Null when the error is not a 400, 403 or 422.
export function sentRejection(err: unknown): string | null {
  if (!(err instanceof SentDm.BadRequestError || err instanceof SentDm.PermissionDeniedError || err instanceof SentDm.UnprocessableEntityError)) return null;
  const body = (err.error ?? {}) as ErrorBody;
  const details = Object.entries(body.error?.details ?? {}).flatMap(([field, list]) => (Array.isArray(list) ? list.map((item) => `${field}: ${item}`) : []));
  const parts = [body.error?.message, ...details].filter((part): part is string => typeof part === 'string' && part.trim() !== '').map((part) => part.trim());
  const sentences = [...new Set(parts)].map((part) => (/[.!?]$/.test(part) ? part : `${part}.`));
  return sentences.length > 0 ? sentences.join(' ') : null;
}

export function explainSentError(err: unknown): Explained | undefined {
  if (!(err instanceof SentDm.APIError)) return undefined;

  const body = (err.error ?? {}) as ErrorBody;
  const code = body.error?.code;
  const requestId = body.meta?.request_id;
  const reason = sentRejection(err) ?? body.error?.message;
  const base = { code, requestId, fix: explainCode(code) ?? undefined };

  if (err instanceof SentDm.APIConnectionError) return { status: 503, message: 'Could not reach Sent. Check the network connection and try again.' };
  if (err instanceof SentDm.AuthenticationError) return { ...base, status: 502, message: 'Sent rejected the organization API key. Check SENT_DM_API_KEY.' };
  if (err instanceof SentDm.PermissionDeniedError) return { ...base, status: 502, message: `Sent refused the request${reason ? `: ${reason}` : ''}` };
  if (err instanceof SentDm.NotFoundError) return { ...base, status: 502, message: 'Sent could not find that profile, agent or number.' };
  if (err instanceof SentDm.RateLimitError) return { ...base, status: 429, message: 'Sent is rate limiting requests. Try again in a moment.' };
  if (err instanceof SentDm.ConflictError) return { ...base, status: 409, message: `Sent refused the change${reason ? `: ${reason}` : ''}` };
  if (err instanceof SentDm.BadRequestError || err instanceof SentDm.UnprocessableEntityError) {
    return { ...base, status: 400, message: `Sent rejected the request${reason ? `: ${reason}` : ''}` };
  }
  return { ...base, status: 502, message: `Sent returned an error${reason ? `: ${reason}` : ` (${err.status})`}` };
}

// An error that carries the HTTP answer. Handlers throw it, `createApi` turns it into an ApiErrorBody.
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details: { code?: string; fix?: string; extra?: Record<string, unknown> } = {},
  ) {
    super(message);
  }

  body(): ApiErrorBody & Record<string, unknown> {
    const { code, fix, extra } = this.details;
    return { error: this.message, ...(code && { code }), ...(fix && { fix }), ...extra };
  }
}

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));
