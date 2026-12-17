import type { CallStatus, CheckState, TenantStatus } from './types';

export type Tone = 'good' | 'warn' | 'bad' | 'info' | '';

export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const TENANT_STATUS: Record<TenantStatus, { label: string; tone: Tone }> = {
  provisioning: { label: 'Provisioning', tone: 'info' },
  ready: { label: 'Ready', tone: 'good' },
  needs_attention: { label: 'Needs attention', tone: 'warn' },
  failed: { label: 'Failed', tone: 'bad' },
};

export const CALL_STATUS: Record<CallStatus, { label: string; tone: Tone }> = {
  initiated: { label: 'Ringing', tone: 'info' },
  answered: { label: 'In progress', tone: 'info' },
  completed: { label: 'Completed', tone: 'good' },
  failed: { label: 'Failed', tone: 'bad' },
  rejected: { label: 'Turned away', tone: 'warn' },
};

export const CHECK_STATE: Record<CheckState, { label: string; tone: Tone }> = {
  done: { label: 'Done', tone: 'good' },
  pending: { label: 'In progress', tone: 'warn' },
  blocked: { label: 'Blocked', tone: 'bad' },
};

export const count = (value: number): string => value.toLocaleString('en-US');

export const plural = (n: number, one: string, many = `${one}s`): string => `${count(n)} ${n === 1 ? one : many}`;

// Sent reports a bare number. The currency is not stated, so none is shown.
export const price = (value: number | null): string | null =>
  value === null ? null : value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });

export const countriesText = (countries: string[] | null): string => (countries === null ? 'Every country' : countries.join(', '));

export function seconds(value: number | null): string {
  if (value === null) return 'n/a';
  if (value < 60) return `${value} s`;
  const minutes = Math.floor(value / 60);
  return `${minutes} min ${value % 60} s`;
}

const dateTime = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'medium' });

export const when = (iso: string): string => {
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? iso : dateTime.format(time);
};

export function ago(iso: string, now = Date.now()): string {
  const secondsAgo = Math.round((now - new Date(iso).getTime()) / 1000);
  if (Number.isNaN(secondsAgo)) return iso;
  if (secondsAgo < 60) return 'just now';
  if (secondsAgo < 3600) return `${Math.floor(secondsAgo / 60)} min ago`;
  if (secondsAgo < 86400) return `${Math.floor(secondsAgo / 3600)} h ago`;
  return `${Math.floor(secondsAgo / 86400)} d ago`;
}
