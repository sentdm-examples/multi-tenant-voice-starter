'use client';

import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { useLoad } from '@/lib/client/hooks';
import type { PublicConfig } from '@/lib/client/types';
import { ErrorNote, Loading } from './Feedback';
import { PresentView } from './PresentView';
import { Topbar } from './Topbar';

interface ConfigState {
  config: PublicConfig | null;
  error: unknown;
  reload: () => Promise<void>;
}

const ConfigContext = createContext<ConfigState | null>(null);

interface ShellProps {
  tag?: string;
  actions?: ReactNode;
  children: ReactNode;
}

export function Shell({ tag, actions, children }: ShellProps) {
  const { data, error, reload } = useLoad<PublicConfig>('/api/config');
  const state = useMemo(() => ({ config: data, error, reload }), [data, error, reload]);

  return (
    <ConfigContext.Provider value={state}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Topbar name={data?.platformName ?? 'Voice platform'} tag={tag} sandbox={data?.sandbox === true}>
        {actions}
      </Topbar>
      <main id="main" className="frame">
        {children}
        <PresentView />
      </main>
    </ConfigContext.Provider>
  );
}

// Renders its children once the public settings are loaded. Pages that need the limits and the account cap use it.
export function ConfigGate({ children }: { children: (config: PublicConfig) => ReactNode }) {
  const state = useContext(ConfigContext);
  if (!state) throw new Error('ConfigGate needs a Shell around it.');
  if (state.config) return <>{children(state.config)}</>;
  if (state.error) {
    return (
      <section className="band pad stack">
        <ErrorNote error={state.error} />
        <div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void state.reload()}>
            Try again
          </button>
        </div>
      </section>
    );
  }
  return (
    <section className="band pad">
      <Loading label="Loading settings" />
    </section>
  );
}

// The public settings, or null while they load. For components that only need a value from them.
export function useConfig(): PublicConfig | null {
  return useContext(ConfigContext)?.config ?? null;
}
