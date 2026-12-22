'use client';

import { useState } from 'react';
import { api } from '@/lib/client/api';
import { countriesText, count, plural, price } from '@/lib/client/format';
import { useAction, useLoad, useVisibleInterval } from '@/lib/client/hooks';
import type { PlatformSetup, TenantList, TenantSummary } from '@/lib/client/types';
import { ErrorNote, Loading } from './Feedback';
import { PageHead, Section, Tiles } from './Layout';
import { Pill, TenantStatusPill } from './Pill';
import { RollLink } from './Roll';

// A compact line above the tenants. A setup that cannot be read shows a neutral line, so the page never fails because of it.
function SetupBanner() {
  const setup = useLoad<PlatformSetup>('/api/operator/setup');
  if (setup.loading) return null;
  const blocked = setup.data ? !setup.data.canCreateTenants : false;
  const done = setup.data?.items.filter((item) => item.state === 'done').length ?? 0;
  return (
    <section className="band pad">
      <div className={`notice ${setup.data ? (blocked ? 'bad' : 'good') : ''}`.trim()} role="status">
        <span>
          <strong>{setup.data ? `Platform setup: ${done} of ${setup.data.items.length} done` : 'Platform setup: could not be read'}</strong>
          {blocked && ' Something blocks creating tenants.'} <a href="/operator/setup">Open Platform setup</a>
        </span>
      </div>
    </section>
  );
}

function FirstTenantCard() {
  return (
    <div className="card entry">
      <h3>Create your first tenant</h3>
      <p>A tenant is one business customer. Creating it makes a Sent sender profile, a voice agent or a callback, a phone number and the limits for its calls.</p>
      <p className="muted">
        Check <a href="/operator/setup">Platform setup</a> first. It shows whether Sent can reach this app.
      </p>
      <RollLink className="btn-primary" text="New tenant" href="/operator/tenants/new" />
    </div>
  );
}

export function OperatorDashboard() {
  const list = useLoad<TenantList>('/api/operator/tenants');
  const retry = useAction();
  const [retrying, setRetrying] = useState<string | null>(null);
  const data = list.data;

  // Live calls change while the page is open, so the list reloads on a timer while the tab is visible.
  useVisibleInterval(() => void list.reload(), 5000, data !== null);

  const retryTenant = async (tenant: TenantSummary) => {
    setRetrying(tenant.id);
    const result = await retry.run(() => api(`/api/operator/tenants/${tenant.id}/retry`, { method: 'POST' }));
    setRetrying(null);
    if (result.ok) await list.reload();
  };

  return (
    <>
      <PageHead eyebrow="Operator" title="Tenants" lede="Each tenant is one Sent sender profile with its own voice number, its own limits and its own calls.">
        <RollLink className="btn-primary" text="New tenant" href="/operator/tenants/new" />
      </PageHead>

      <SetupBanner />

      {list.loading && (
        <section className="band pad">
          <Loading label="Loading tenants" />
        </section>
      )}

      {!data && list.error !== null && (
        <section className="band pad stack">
          <ErrorNote error={list.error} />
          <div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void list.reload()}>
              Try again
            </button>
          </div>
        </section>
      )}

      {data && (
        <>
          <Section id="totals" title="Overview" hint="Usage covers the last 30 days. Prices are as reported by Sent.">
            <Tiles
              items={[
                { label: 'Tenants', value: count(data.totals.tenants) },
                { label: 'Ready', value: count(data.totals.ready), tone: 'good' },
                { label: 'Needs attention', value: count(data.totals.needsAttention), tone: data.totals.needsAttention ? 'warn' : undefined },
                { label: 'Failed', value: count(data.totals.failed), tone: data.totals.failed ? 'bad' : undefined },
                { label: 'Live calls now', value: count(data.totals.live) },
              ]}
            />
            <Tiles
              items={[
                { label: 'Calls, 30 days', value: count(data.totals.usage30d.calls) },
                { label: 'Turned away', value: count(data.totals.usage30d.limitHits), tone: data.totals.usage30d.limitHits ? 'warn' : undefined },
                { label: 'Minutes, 30 days', value: count(data.totals.usage30d.minutes) },
                { label: 'Price, 30 days', value: price(data.totals.usage30d.price) ?? '0.00' },
              ]}
            />
            <CommitmentNote committed={data.totals.committedCalls} cap={data.totals.accountCallCap} capHits={data.totals.usage30d.accountCapHits} />
          </Section>

          <Section id="tenants" title={plural(data.tenants.length, 'tenant')}>
            <div className="stack">
              {retry.error !== null && <ErrorNote error={retry.error} />}
              {list.error !== null && <ErrorNote error={list.error} />}
              {data.tenants.length === 0 ? (
                <FirstTenantCard />
              ) : (
                <ul className="list">
                  {data.tenants.map((tenant) => (
                    <TenantRow key={tenant.id} tenant={tenant} busy={retrying === tenant.id} disabled={retry.pending} onRetry={() => void retryTenant(tenant)} />
                  ))}
                </ul>
              )}
            </div>
          </Section>
        </>
      )}
    </>
  );
}

// The tenant limits add up. When they add up to more than the Sent account's cap, one busy tenant can still starve the others,
// because the account cap is shared and Sent refuses the call over it with concurrent_call_limit.
function CommitmentNote({ committed, cap, capHits }: { committed: number; cap: number; capHits: number }) {
  const over = committed > cap;
  return (
    <div className={`notice ${over || capHits > 0 ? 'bad' : 'good'}`} role="status">
      <span>
        <strong>
          Tenant limits add up to {count(committed)} concurrent calls. The Sent account allows {count(cap)} at once.
        </strong>{' '}
        {over
          ? 'The limits can add up to more than the account allows, so one busy tenant can use slots another tenant was promised. Lower a limit or ask Sent to raise the account cap.'
          : 'Every tenant can use its full limit at the same time.'}
        {capHits > 0 && ` Sent refused ${count(capHits)} calls at the account cap in the last 30 days.`}
      </span>
    </div>
  );
}

interface RowProps {
  tenant: TenantSummary;
  busy: boolean;
  disabled: boolean;
  onRetry: () => void;
}

function TenantRow({ tenant, busy, disabled, onRetry }: RowProps) {
  const usage = tenant.usage30d;
  return (
    <li className={`trow ${tenant.status === 'failed' ? 'failed' : ''}`.trim()}>
      <div className="cell">
        <strong>{tenant.name}</strong>
        <span className="muted">
          {tenant.number ?? 'No number yet'}
          {tenant.routing === 'agent' ? ', voice agent' : ', answered by this app'}
        </span>
      </div>
      <div className="cell">
        <span className="chips">
          <TenantStatusPill status={tenant.status} />
          {tenant.suspended && <Pill text="Suspended" tone="warn" />}
        </span>
        <span className="muted">{tenant.statusDetail}</span>
      </div>
      <div className="cell">
        <span className="nums">
          <span>
            <b>{count(tenant.live)}</b> of {count(tenant.limits.maxConcurrentCalls)} live
          </span>
        </span>
        <span className="muted">Countries: {countriesText(tenant.limits.allowedCountries)}</span>
      </div>
      <div className="cell">
        <span className="nums">
          <span>
            <b>{count(usage.calls)}</b> calls
          </span>
          <span>
            <b>{count(usage.limitHits)}</b> turned away
          </span>
        </span>
        <span className="muted">
          {usage.minutes} min, price {price(usage.price) ?? '0.00'}, 30 days
        </span>
      </div>
      <div className="actions">
        {tenant.status === 'failed' && (
          <button type="button" className="btn btn-primary btn-sm" disabled={disabled} onClick={onRetry} aria-label={`Retry setting up ${tenant.name}`}>
            {busy ? 'Retrying' : 'Retry'}
          </button>
        )}
        <a className="btn btn-ghost btn-sm" href={`/operator/tenants/${tenant.id}`} aria-label={`Open ${tenant.name}`}>
          Open
        </a>
      </div>
    </li>
  );
}
