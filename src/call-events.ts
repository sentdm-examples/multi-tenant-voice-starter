import { isE164 } from './countries';
import type { CallEvent } from './store';

export const CALL_EVENTS = ['call.initiated', 'call.answered', 'call.agent_connected', 'call.completed', 'call.failed', 'call.recording_ready'] as const;

export interface ParsedCallEvent {
  // The account the event belongs to: a sender profile id for a tenant, or the organization id for the organization's own numbers.
  accountId: string;
  event: CallEvent;
}

const asRecord = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
const validDate = (value: unknown): string | null => {
  const raw = text(value);
  return raw && !Number.isNaN(Date.parse(raw)) ? new Date(raw).toISOString() : null;
};

// Reads a `call` webhook. Webhook payloads are snake_case: call_id, duration_seconds. A signed body that is not a call event this
// app knows returns null. The handler still answers 200 for it, because an error status makes Sent retry and, when deliveries keep
// failing, can turn the webhook off.
export function parseCallEvent(body: unknown, receivedAt: Date): ParsedCallEvent | null {
  const root = asRecord(body);
  if (root.field !== 'call') return null;
  const name = text(root.event);
  if (!name || !(CALL_EVENTS as readonly string[]).includes(name)) return null;
  const payload = asRecord(root.payload);
  const accountId = text(payload.account_id);
  const callId = text(payload.call_id);
  const number = text(payload.number);
  if (!accountId || !callId || !number || !isE164(number)) return null;
  const duration = payload.duration_seconds;
  const price = payload.price;
  return {
    accountId,
    event: {
      event: name,
      callId,
      number,
      mode: text(payload.mode),
      agentId: text(payload.agent_id),
      occurredAt: validDate(payload.updated_at) ?? validDate(root.timestamp) ?? receivedAt.toISOString(),
      durationSeconds: typeof duration === 'number' && Number.isFinite(duration) && duration >= 0 ? Math.round(duration) : null,
      price: typeof price === 'number' && Number.isFinite(price) && price >= 0 ? price : null,
      reason: text(payload.reason),
    },
  };
}
