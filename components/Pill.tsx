import { CALL_STATUS, CHECK_STATE, TENANT_STATUS, type Tone } from '@/lib/client/format';
import type { CallStatus, CheckState, TenantStatus } from '@/lib/client/types';

export function Pill({ text, tone = '' }: { text: string; tone?: Tone }) {
  return <span className={`pill ${tone}`.trim()}>{text}</span>;
}

export function TenantStatusPill({ status }: { status: TenantStatus }) {
  const { label, tone } = TENANT_STATUS[status];
  return <Pill text={label} tone={tone} />;
}

export function CallStatusPill({ status }: { status: CallStatus }) {
  const { label, tone } = CALL_STATUS[status];
  return <Pill text={label} tone={tone} />;
}

export function CheckStatePill({ state }: { state: CheckState }) {
  const { label, tone } = CHECK_STATE[state];
  return <Pill text={label} tone={tone} />;
}
