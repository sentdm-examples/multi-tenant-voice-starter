'use client';

import { type FormEvent, useState } from 'react';
import { api } from '@/lib/client/api';
import { focusFirstInvalid } from '@/lib/client/guide';
import { useAction } from '@/lib/client/hooks';
import type { PublicConfig, TenantDetail } from '@/lib/client/types';
import { useConfig } from './Shell';
import { type Errors, type LimitFields, validateLimits } from '@/lib/client/validate';
import { ErrorNote } from './Feedback';
import { RollButton } from './Roll';
import { TextField } from './TextField';

const fieldsOf = (tenant: TenantDetail): LimitFields => ({
  maxConcurrentCalls: String(tenant.limits.maxConcurrentCalls),
  allowedCountries: tenant.limits.allowedCountries?.join(', ') ?? '',
  maxCallSeconds: String(tenant.limits.maxCallSeconds),
});

export function LimitsForm({ tenant, onSaved }: { tenant: TenantDetail; onSaved: (tenant: TenantDetail) => void }) {
  const config: PublicConfig | null = useConfig();
  const [fields, setFields] = useState<LimitFields>(() => fieldsOf(tenant));
  const [errors, setErrors] = useState<Errors<keyof LimitFields>>({});
  const [saved, setSaved] = useState('');
  const save = useAction();

  const set = (key: keyof LimitFields) => (value: string) => {
    setFields((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
    setSaved('');
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const checked = validateLimits(fields, config?.accountCallCap ?? 50);
    setErrors(checked.errors);
    if (!checked.value) return focusFirstInvalid(event.currentTarget);
    const result = await save.run(() => api<TenantDetail>(`/api/operator/tenants/${encodeURIComponent(tenant.id)}`, { method: 'PATCH', body: checked.value }));
    if (result.ok) {
      onSaved(result.value);
      setFields(fieldsOf(result.value));
      setSaved(tenant.enforcedBy === 'sent_and_app' ? 'Saved here and written to the agent at Sent. Calls that are already going keep the limits they started with.' : 'Saved. The next call question uses the new limits.');
    }
  };

  return (
    <form className="form" noValidate onSubmit={submit} aria-busy={save.pending}>
      <TextField label="Max concurrent calls" value={fields.maxConcurrentCalls} onChange={set('maxConcurrentCalls')} error={errors.maxConcurrentCalls} inputMode="numeric" />
      <TextField label="Allowed countries" value={fields.allowedCountries} onChange={set('allowedCountries')} error={errors.allowedCountries} hint="Two letter codes separated by commas. Empty allows every country." />
      <TextField label="Max call length in seconds" value={fields.maxCallSeconds} onChange={set('maxCallSeconds')} error={errors.maxCallSeconds} inputMode="numeric" />
      <ErrorNote error={save.error} />
      <div className="form-foot">
        <span className="muted" role="status">
          {saved}
        </span>
        <RollButton type="submit" className="btn-primary" text="Save limits" disabled={save.pending} />
      </div>
    </form>
  );
}
