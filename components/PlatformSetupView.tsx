'use client';

import { api } from '@/lib/client/api';
import { useAction, useLoad } from '@/lib/client/hooks';
import type { PlatformSetup } from '@/lib/client/types';
import { ChecklistRows } from './ChecklistRows';
import { ErrorNote, Loading } from './Feedback';
import { PageHead, Section } from './Layout';
import { Pill } from './Pill';

export function PlatformSetupView() {
  const { data, error, loading, setData, reload } = useLoad<PlatformSetup>('/api/operator/setup');
  const refresh = useAction();

  const checkAgain = async () => {
    const result = await refresh.run(() => api<PlatformSetup>('/api/operator/setup/refresh', { method: 'POST' }));
    if (result.ok) setData(result.value);
    else await reload();
  };

  return (
    <>
      <PageHead
        eyebrow="Operator"
        title="Platform setup"
        lede="Checks that Sent can reach this app before tenants are created. Sent posts a signed question to the callback address for each call, and delivers the call events of every tenant to one webhook."
      >
        <button type="button" className="btn btn-ghost btn-sm" disabled={refresh.pending || loading} onClick={() => void checkAgain()}>
          {refresh.pending ? 'Checking' : 'Check again'}
        </button>
      </PageHead>

      {loading && (
        <section className="band pad">
          <Loading label="Checking the platform" />
        </section>
      )}

      {!data && error !== null && (
        <section className="band pad">
          <ErrorNote error={error} />
        </section>
      )}

      {data && (
        <>
          <Section id="summary" title="Summary">
            <div className="chips">
              <Pill text={data.canCreateTenants ? 'Tenants can be created' : 'Fix the blocked items before creating tenants'} tone={data.canCreateTenants ? 'good' : 'bad'} />
              {data.sandbox && <Pill text="Sandbox mode is on" tone="warn" />}
            </div>
            <ErrorNote error={refresh.error} />
          </Section>
          <Section id="checklist" title="Checklist">
            <ChecklistRows items={data.items} />
          </Section>
        </>
      )}
    </>
  );
}
