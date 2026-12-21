'use client';

import { useState } from 'react';
import { api } from '@/lib/client/api';
import { ago, count, countriesText, plural, price, seconds, when } from '@/lib/client/format';
import { useAction, useLoad, useVisibleInterval } from '@/lib/client/hooks';
import type { CallbackTest, TenantDetail } from '@/lib/client/types';
import { BrowserCallPanel } from './BrowserCallPanel';
import { ChecklistRows } from './ChecklistRows';
import { ConfirmDialog } from './ConfirmDialog';
import { CopyBox } from './CopyBox';
import { ErrorNote, Loading } from './Feedback';
import { PageHead, Section, Tiles } from './Layout';
import { LimitsForm } from './LimitsForm';
import { CallStatusPill, Pill, TenantStatusPill } from './Pill';

type Open = 'suspend' | 'delete' | 'rotate' | null;

export function TenantDetailView({ id }: { id: string }) {
  const base = `/api/operator/tenants/${encodeURIComponent(id)}`;
  const { data, error, loading, setData, reload } = useLoad<TenantDetail>(base);
  const [open, setOpen] = useState<Open>(null);
  const [notice, setNotice] = useState('');
  const [test, setTest] = useState<CallbackTest | null>(null);
  const act = useAction();
  const confirm = useAction();

  // Calls start and end while the page is open.
  useVisibleInterval(() => void reload(), 4000, data !== null && open === null);

  const close = () => {
    setOpen(null);
    confirm.clear();
  };

  const run = async (path: string, message: string, method: 'POST' | 'DELETE' = 'POST') => {
    setNotice('');
    setTest(null);
    const result = await act.run(() => api<TenantDetail | { tenant: TenantDetail; updated?: number }>(`${base}${path}`, { method }));
    if (!result.ok) return;
    const value = result.value;
    setData('tenant' in value ? value.tenant : value);
    setNotice(message);
  };

  const runTest = async () => {
    setNotice('');
    const result = await act.run(() => api<CallbackTest>(`${base}/test-callback`, { method: 'POST' }));
    if (result.ok) setTest(result.value);
  };

  const confirmed = async (path: string, message: string, method: 'POST' | 'DELETE' = 'POST') => {
    const result = await confirm.run(() => api<TenantDetail | { ok: true }>(`${base}${path}`, { method }));
    if (!result.ok) return;
    close();
    if (method === 'DELETE') {
      window.location.href = '/operator';
      return;
    }
    setData(result.value as TenantDetail);
    setNotice(message);
  };

  if (loading) {
    return (
      <section className="band pad">
        <Loading label="Loading the tenant" />
      </section>
    );
  }
  if (!data) {
    return (
      <section className="band pad stack">
        <ErrorNote error={error} />
        <div>
          <a className="btn btn-ghost btn-sm" href="/operator">
            Back to tenants
          </a>
        </div>
      </section>
    );
  }

  const usage = data.usage30d;
  const busy = act.pending;
  return (
    <>
      <PageHead eyebrow="Tenant" title={data.name} lede={data.statusDetail}>
        <div className="chips">
          <TenantStatusPill status={data.status} />
          {data.suspended && <Pill text="Suspended" tone="warn" />}
        </div>
      </PageHead>

      <Section id="actions" title="Actions">
        <div className="stack">
          <div className="head-actions">
            {data.status === 'failed' && (
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void run('/retry', 'Retry finished. Check the status above.')}>
                Retry setup
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy || !data.profileId} onClick={() => void run('/refresh', 'Read the number and the agent from Sent again.')}>
              Refresh from Sent
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy || !data.number} onClick={() => void run('/reconcile', 'Read the recent calls of this number from Sent.')}>
              Reconcile calls
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy || !data.number} onClick={() => void runTest()}>
              Test the callback
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy || !data.number} onClick={() => setOpen('rotate')}>
              Rotate callback secret
            </button>
            {data.suspended ? (
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void run('/resume', 'The tenant takes calls again.')}>
                Resume
              </button>
            ) : (
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy || data.status === 'failed'} onClick={() => setOpen('suspend')}>
                Suspend
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-danger btn-sm" onClick={() => setOpen('delete')}>
              Delete
            </button>
          </div>
          <p className="muted" role="status">
            {notice}
          </p>
          {test && (
            <div className={`notice ${test.outcome === 'ok' ? 'good' : 'bad'}`} role="status">
              <span>
                <strong>Callback test: {test.outcome}.</strong> {test.outcome === 'ok' ? 'Sent posted a signed test question to this app and the answer was valid.' : (test.message ?? 'The callback did not answer with a usable answer.')}
              </span>
            </div>
          )}
          <ErrorNote error={act.error ?? error} />
        </div>
      </Section>

      <Section id="checks" title="Setup checks" hint="What this tenant needs before its calls reach it.">
        <ChecklistRows items={data.checks} />
      </Section>

      <BrowserCallPanel tenant={data} />

      <Section id="limits" title="Limits" hint={`${data.enforcedBy === 'sent_and_app' ? 'Written to the tenant\u2019s agent at Sent, which turns a call over the limit away. This app also applies them to every call question it is asked.' : 'This app applies them to every call question. This tenant has no agent, so Sent holds no limits for it.'} A call counts as live until it has ended or gone stale, which is its longest length plus five minutes after it was last heard from. At the limit, Sent is asked which calls have ended. Recent calls below say which calls count.`}>
        <div className="stack">
          <Tiles
            items={[
              { label: 'Live calls', value: `${count(data.live)} of ${count(data.limits.maxConcurrentCalls)}`, tone: data.live >= data.limits.maxConcurrentCalls ? 'warn' : undefined },
              { label: 'Allowed countries', value: countriesText(data.limits.allowedCountries) },
              { label: 'Max call length', value: seconds(data.limits.maxCallSeconds) },
              { label: 'Limits at Sent', value: data.enforcedBy === 'app' ? 'Not used' : data.limitsInSync ? 'In sync' : 'Out of sync', tone: data.enforcedBy === 'sent_and_app' && !data.limitsInSync ? 'bad' : undefined },
            ]}
          />
          <LimitsForm tenant={data} onSaved={setData} />
        </div>
      </Section>

      <Section id="usage" title="Usage, last 30 days" hint="Counted from the calls this app saw. Prices are as reported by Sent, without a currency.">
        <Tiles
          items={[
            { label: 'Calls', value: count(usage.calls) },
            { label: 'Completed', value: count(usage.completed), tone: 'good' },
            { label: 'Turned away at a limit', value: count(usage.limitHits), tone: usage.limitHits ? 'warn' : undefined },
            { label: 'Refused at the account cap', value: count(usage.accountCapHits), tone: usage.accountCapHits ? 'bad' : undefined },
            { label: 'Minutes', value: count(usage.minutes) },
            { label: 'Price', value: price(usage.price) ?? '0.00' },
          ]}
        />
      </Section>

      <Section id="calls" title={`Recent ${plural(data.calls.length, 'call')}`} hint="Newest first. The reason names who turned a call away and why.">
        {data.calls.length === 0 ? (
          <div className="empty">
            <strong>No calls yet</strong>
            <span>Calls appear here when Sent asks this app about one, or sends its call webhooks.</span>
          </div>
        ) : (
          // biome-ignore lint/a11y/noNoninteractiveTabindex lint/a11y/useSemanticElements: a scrollable region has to take the keyboard focus (axe scrollable-region-focusable), and a section may not carry tabIndex
          <div className="table-wrap" role="region" aria-label="Recent calls" tabIndex={0}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Started</th>
                  <th scope="col">Other party</th>
                  <th scope="col">Answered by</th>
                  <th scope="col">Status</th>
                  <th scope="col">Length</th>
                  <th scope="col" className="reason">
                    Reason
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.calls.map((call) => (
                  <tr key={call.id}>
                    <td>
                      <time dateTime={call.startedAt}>{when(call.startedAt)}</time>
                    </td>
                    <td>
                      <span className="mono">{call.peerMasked ?? 'not known'}</span>
                      {call.peerCountry && <span className="muted"> ({call.peerCountry})</span>}
                      {call.direction && <span className="muted">, {call.direction}</span>}
                    </td>
                    <td>{call.mode === 'agent' ? 'Agent' : call.mode === 'inapp' || call.decision ? 'This app' : 'Not known'}</td>
                    <td>
                      <CallStatusPill status={call.status} />
                    </td>
                    <td>{seconds(call.durationSeconds)}</td>
                    <td className="reason">
                      {call.outcome ?? (call.failureReason ? <span className="mono">{call.failureReason}</span> : '')}
                      {call.liveNote && <div className="muted live-note">{call.liveNote}</div>}
                      {call.decisionMs !== null && <div className="muted decision-time">decided in {call.decisionMs} ms</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section id="details" title="Details">
        <dl className="details">
          <dt>Sender profile</dt>
          <dd className="mono">{data.profileId ?? 'not created yet'}</dd>
          <dt>Voice agent</dt>
          <dd className="mono">{data.routing === 'agent' ? (data.agentId ?? 'not created yet') : 'none, this app answers'}</dd>
          <dt>Number</dt>
          <dd className="mono">
            {data.number ?? 'none yet'} {data.numberStatus && `(${data.numberStatus.toLowerCase()}${data.routesTo ? `, routes to ${data.routesTo}` : ''})`}
          </dd>
          <dt>Front desk</dt>
          <dd className="mono">{data.forwardNumber ?? 'none'}</dd>
          <dt>Greeting</dt>
          <dd>{data.greeting ?? 'none'}</dd>
          <dt>Agent address</dt>
          <dd className="mono">{data.websocketUrl ?? 'none, the agent connects in to Sent'}</dd>
          <dt>Billing</dt>
          <dd>{data.billing === 'organization' ? 'The organization pays' : 'The tenant pays first'}</dd>
          <dt>Created</dt>
          <dd>
            {when(data.createdAt)} ({ago(data.createdAt)})
          </dd>
        </dl>
        {data.callbackUrl && (
          <div className="stack">
            <p className="muted">Sent posts call questions for this number to:</p>
            <CopyBox value={data.callbackUrl} label="Callback address" />
          </div>
        )}
      </Section>

      <ConfirmDialog open={open === 'suspend'} title={`Suspend ${data.name}?`} confirmLabel="Suspend" pending={confirm.pending} error={confirm.error} onConfirm={() => void confirmed('/suspend', 'The tenant is suspended.')} onClose={close}>
        <p>This app turns away every call to this tenant at once, and Sent turns the number off so calls no longer reach its agent. The tenant keeps its profile, agent and number. Resume turns it back on.</p>
      </ConfirmDialog>

      <ConfirmDialog open={open === 'rotate'} title="Rotate the callback secret?" confirmLabel="Rotate secret" pending={confirm.pending} error={confirm.error} onConfirm={() => void confirmed('/rotate-callback-secret', 'The secret was rotated.')} onClose={close}>
        <p>Sent stops signing with the old secret the moment it answers. Questions that arrive before this app has stored the new one are refused with 401, which Sent treats as a refusal of the call. Rotate at a quiet moment.</p>
      </ConfirmDialog>

      <ConfirmDialog open={open === 'delete'} title={`Delete ${data.name}?`} confirmLabel="Delete tenant" danger pending={confirm.pending} error={confirm.error} onConfirm={() => void confirmed('', '', 'DELETE')} onClose={close}>
        <p>
          This turns the number off, unbinds and deletes the agent, deletes the Sent sender profile and removes the tenant and its call history from this app. Sent does not document what happens to the phone number once its profile is gone, so check the
          number in the Sent dashboard afterwards. A refusal from Sent keeps the tenant, and the delete can be run again.
        </p>
      </ConfirmDialog>
    </>
  );
}
