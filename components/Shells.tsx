import type { ReactNode } from 'react';
import { Shell } from './Shell';
import { SignOutButton } from './SignOutButton';

export function OperatorShell({ children }: { children: ReactNode }) {
  return (
    <Shell
      tag="Operator"
      actions={
        <>
          <a className="btn btn-ghost btn-sm" href="/operator">
            Tenants
          </a>
          <a className="btn btn-ghost btn-sm" href="/operator/setup">
            Setup
          </a>
          <SignOutButton />
        </>
      }
    >
      {children}
    </Shell>
  );
}
