import type { APIRequestContext } from '@playwright/test';
import { MOCK_URL } from '../env';

// The control routes of the offline mock of Sent (scripts/mock-sent.ts). They need no key.

export interface PlacedCall {
  callId: string;
  mode: 'agent' | 'inapp';
  // connected and rejected are decided by the app's callback. agent and agent_busy are decided by the mock for an agent tenant.
  outcome: 'connected' | 'rejected' | 'agent' | 'agent_busy' | 'hangup' | 'callback_failed' | 'number_off' | 'account_cap';
  reason?: string;
  peerCountry: string | null;
}

export interface CallOptions {
  peer?: string | null;
  direction?: 'inbound' | 'outbound';
  durationMs?: number;
  // The call connects and is never ended and never answered.
  stuck?: boolean;
  // The call ends at Sent, and its end webhook never arrives.
  loseEnd?: boolean;
  // The call is left out of Sent's list of calls.
  unlisted?: boolean;
  // The call connects with no answered event, and Sent's record stays INITIATED.
  noAnswerSignal?: boolean;
  // The call started this many seconds ago.
  backdateSeconds?: number;
}

export async function placeCall(request: APIRequestContext, number: string, options: CallOptions = {}, mockUrl = MOCK_URL): Promise<PlacedCall> {
  const { peer = '+12125550142', ...rest } = options;
  const response = await request.post(`${mockUrl}/__mock/calls`, { data: { number, peer, ...rest } });
  if (!response.ok()) throw new Error(`The mock answered ${response.status()} to a call.`);
  const body = (await response.json()) as PlacedCall & { error?: string };
  if (body.error) throw new Error(body.error);
  return body;
}

// Makes the reads of Sent's call list for one number fail or answer late. Other numbers are not affected.
export async function setCallListFault(request: APIRequestContext, number: string, fault: { fail?: boolean; delayMs?: number }, mockUrl = MOCK_URL): Promise<void> {
  const response = await request.post(`${mockUrl}/__mock/call-list`, { data: { number, ...fault } });
  if (!response.ok()) throw new Error(`The mock answered ${response.status()} to a call list setting.`);
}

export interface MockState {
  agents: { id: string; name: string; profileId: string; limits: { max_call_seconds: number; max_concurrent_calls: number; allowed_countries: string[] | null } }[];
  numbers: { number: string; profileId: string; status: string; routesTo: string; agentId: string | null }[];
  listReads: Record<string, number>;
  calls: number;
  live: number;
}

export async function mockState(request: APIRequestContext, mockUrl = MOCK_URL): Promise<MockState> {
  return (await (await request.get(`${mockUrl}/__mock/state`)).json()) as MockState;
}
