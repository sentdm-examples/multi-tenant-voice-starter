'use client';

import { type FormEvent, useState } from 'react';
import { api, ApiError, failedTenantOf } from '@/lib/client/api';
import { focusFirstInvalid } from '@/lib/client/guide';
import { useAction } from '@/lib/client/hooks';
import type { CreateTenantInput, CreateTenantResult, PublicConfig, Routing } from '@/lib/client/types';
import { type Errors, parseCountryList, type TenantFields, validateLimits, validateTenant } from '@/lib/client/validate';
import { OneTimeSecret } from './CopyBox';
import { ErrorNote } from './Feedback';
import { Section } from './Layout';
import { TenantStatusPill } from './Pill';
import { RollButton, RollLink } from './Roll';
import { TextField } from './TextField';

const CONFLICT_FIELD: Record<string, keyof TenantFields> = { name_taken: 'name', number_taken: 'number' };

export function CreateTenantForm({ config }: { config: PublicConfig }) {
  const [fields, setFields] = useState<TenantFields>({ name: '', forwardNumber: '', number: '', areaCode: '', websocketUrl: '', routing: 'agent' });
  const [limits, setLimits] = useState({
    maxConcurrentCalls: String(config.defaults.maxConcurrentCalls),
    allowedCountries: config.defaults.allowedCountries?.join(', ') ?? '',
    maxCallSeconds: String(config.defaults.maxCallSeconds),
  });
  const [billing, setBilling] = useState<'organization' | 'tenant'>('organization');
  const [greeting, setGreeting] = useState('');
  const [errors, setErrors] = useState<Errors<keyof TenantFields | 'maxConcurrentCalls' | 'allowedCountries' | 'maxCallSeconds'>>({});
  const [created, setCreated] = useState<CreateTenantResult | null>(null);
  const create = useAction();

  const set = (key: keyof TenantFields) => (value: string) => {
    setFields((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  };
  const setLimit = (key: keyof typeof limits) => (value: string) => {
    setLimits((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const found = validateTenant(fields);
    const checked = validateLimits(limits, config.accountCallCap);
    setErrors({ ...found, ...checked.errors });
    if (Object.keys(found).length > 0 || !checked.value) return focusFirstInvalid(form);
    const body: CreateTenantInput = {
      name: fields.name.trim(),
      routing: fields.routing,
      billing,
      ...(greeting.trim() && { greeting: greeting.trim() }),
      ...(fields.forwardNumber.trim() && { forwardNumber: fields.forwardNumber.trim() }),
      ...(fields.number.trim() && { number: fields.number.trim() }),
      ...(fields.areaCode.trim() && { areaCode: fields.areaCode.trim() }),
      ...(fields.routing === 'agent' && fields.websocketUrl.trim() && { websocketUrl: fields.websocketUrl.trim() }),
      maxConcurrentCalls: checked.value.maxConcurrentCalls,
      allowedCountries: parseCountryList(limits.allowedCountries),
      maxCallSeconds: checked.value.maxCallSeconds,
    };
    const result = await create.run(() => api<CreateTenantResult>('/api/operator/tenants', { method: 'POST', body }));
    if (result.ok) setCreated(result.value);
  };

  if (created) return <Created result={created} />;

  const conflict = create.error instanceof ApiError && create.error.code ? CONFLICT_FIELD[create.error.code] : undefined;
  const failedTenant = failedTenantOf(create.error);
  const routing = fields.routing;

  return (
    <Section id="create" title="Tenant details">
      <form className="form" noValidate onSubmit={submit} aria-busy={create.pending}>
        <TextField label="Business name" value={fields.name} onChange={set('name')} error={errors.name ?? (conflict === 'name' ? 'A tenant with this name already exists.' : undefined)} hint="2 to 40 characters. It names the Sent sender profile and the voice agent." maxLength={40} />

        <fieldset>
          <legend>Who answers calls</legend>
          <div className="options two">
            {(
              [
                ['agent', 'A voice agent', 'Sent creates an agent for this tenant and binds the number to it. Sent holds the limits on the agent. One agent per tenant counts against the account agent cap.'],
                ['callback', 'This app', 'Sent asks this app what to do with each call and this app enforces the limits. The call rings the front desk number.'],
              ] as [Routing, string, string][]
            ).map(([value, title, text]) => (
              <label key={value} className="option">
                <input type="radio" name="routing" checked={routing === value} onChange={() => setFields((prev) => ({ ...prev, routing: value }))} />
                <strong>{title}</strong>
                <span>{text}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <TextField
          label={routing === 'callback' ? 'Front desk number' : 'Front desk number, optional'}
          inputMode="tel"
          value={fields.forwardNumber}
          onChange={set('forwardNumber')}
          error={errors.forwardNumber}
          hint={routing === 'callback' ? 'The number that rings when a call is allowed, in E.164 format.' : 'Where the agent may transfer a call, and where a call goes when the agent cannot take it. E.164 format.'}
          placeholder="+12125550199"
        />
        {routing === 'agent' && (
          <TextField
            label="Agent address, optional"
            value={fields.websocketUrl}
            onChange={set('websocketUrl')}
            error={errors.websocketUrl}
            hint="A wss:// address that Sent connects to for each call. Leave it empty when the agent connects in to Sent. Sent then shows a signing secret once."
            placeholder="wss://agent.example.com/calls"
          />
        )}

        <div className="field">
          <label htmlFor="greeting">Greeting, optional</label>
          <textarea id="greeting" rows={2} maxLength={4096} value={greeting} onChange={(event) => setGreeting(event.target.value)} placeholder="Thanks for calling. How can I help?" />
          <small>What the caller hears first when an agent answers. It defaults to a greeting with the business name.</small>
        </div>

        <fieldset>
          <legend>Limits</legend>
          <div className="stack">
            <TextField label="Max concurrent calls" inputMode="text" value={limits.maxConcurrentCalls} onChange={setLimit('maxConcurrentCalls')} error={errors.maxConcurrentCalls} hint={`1 to ${config.accountCallCap}, the concurrent call cap of the Sent account.`} />
            <TextField label="Allowed countries" value={limits.allowedCountries} onChange={setLimit('allowedCountries')} error={errors.allowedCountries} hint="Two letter codes separated by commas, such as US, CA. Leave it empty to allow every country." />
            <TextField label="Max call length in seconds" value={limits.maxCallSeconds} onChange={setLimit('maxCallSeconds')} error={errors.maxCallSeconds} hint="60 to 14400. Sent ends an agent call at this length." />
          </div>
        </fieldset>

        <fieldset>
          <legend>Phone number</legend>
          <div className="stack">
            <TextField label="A number the tenant already holds, optional" inputMode="tel" value={fields.number} onChange={set('number')} error={errors.number ?? (conflict === 'number' ? 'Another tenant uses this number.' : undefined)} hint="In E.164 format. Leave it empty to be given a new US number. A new number is requested from Sent and can cost money." placeholder="+12125550100" />
            <TextField label="Area code for a new number, optional" inputMode="numeric" value={fields.areaCode} onChange={set('areaCode')} error={errors.areaCode} hint="Three digits. Only used when no number is given." maxLength={3} />
          </div>
        </fieldset>

        <fieldset>
          <legend>Billing</legend>
          <div className="options two">
            {(
              [
                ['organization', 'The organization pays', 'Every charge goes to the organization.'],
                ['tenant', 'The tenant pays first', 'The profile pays from its own balance and the organization covers what the balance cannot.'],
              ] as ['organization' | 'tenant', string, string][]
            ).map(([value, title, text]) => (
              <label key={value} className="option">
                <input type="radio" name="billing" checked={billing === value} onChange={() => setBilling(value)} />
                <strong>{title}</strong>
                <span>{text}</span>
              </label>
            ))}
          </div>
        </fieldset>

        {!config.callbackUrl && (
          <div className="error-note" role="alert">
            <strong>PUBLIC_BASE_URL is not set.</strong>
            <span>Sent needs an address to post call questions to, so creating a tenant fails until it is set. Open Platform setup for the steps.</span>
          </div>
        )}
        <ErrorNote error={create.error} />
        {failedTenant && (
          <div className="notice" role="status">
            <span>
              The tenant {failedTenant.name} was saved with status <TenantStatusPill status={failedTenant.status} /> and keeps what was already created at Sent. <a href={`/operator/tenants/${failedTenant.id}`}>Open it</a> to retry.
            </span>
          </div>
        )}
        <div className="form-foot">
          <span className="muted">The tenant starts with the limits above. They can be changed later.</span>
          <RollButton type="submit" className="btn-primary" text="Create tenant" disabled={create.pending} />
        </div>
      </form>
    </Section>
  );
}

function Created({ result }: { result: CreateTenantResult }) {
  const tenant = result.tenant;
  return (
    <Section id="created" title={`${tenant.name} is created`}>
      <div className="stack">
        <div className="chips">
          <TenantStatusPill status={tenant.status} />
          <span className="muted">{tenant.statusDetail}</span>
        </div>
        <p>
          Number: <span className="mono">{tenant.number ?? 'not assigned yet'}</span>. Calls to it are {tenant.routing === 'agent' ? 'answered by the tenant\u2019s voice agent' : 'decided by this app'}, with at most {tenant.limits.maxConcurrentCalls} at once.
        </p>
        {result.agentSigningSecret && <OneTimeSecret secret={result.agentSigningSecret} />}
        <div className="head-actions">
          <RollLink className="btn-primary" text="Open the tenant" href={`/operator/tenants/${tenant.id}`} />
          <a className="btn btn-ghost" href="/operator/tenants/new">
            Create another
          </a>
        </div>
      </div>
    </Section>
  );
}
