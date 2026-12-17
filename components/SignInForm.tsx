'use client';

import { type FormEvent, useState } from 'react';
import { api } from '@/lib/client/api';
import { focusFirstInvalid } from '@/lib/client/guide';
import { useAction } from '@/lib/client/hooks';
import { ErrorNote } from './Feedback';
import { RollButton } from './Roll';
import { TextField } from './TextField';

export function SignInForm({ expired = false }: { expired?: boolean }) {
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const login = useAction();

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setProblem(null);
    if (password === '') {
      setProblem('Enter the operator password.');
      return focusFirstInvalid(event.currentTarget);
    }
    const result = await login.run(() => api('/api/operator/login', { method: 'POST', body: { password } }));
    if (result.ok) window.location.href = '/operator';
  };

  return (
    <form className="form" noValidate onSubmit={submit} aria-busy={login.pending}>
      {expired && (
        <div className="notice" role="status">
          <strong>Your session ended</strong>
          <span>Sign in again to continue. Sessions last 12 hours.</span>
        </div>
      )}
      <TextField label="Password" type="password" autoComplete="current-password" reveal value={password} onChange={setPassword} error={problem ?? undefined} />
      <ErrorNote error={login.error} />
      <div className="form-foot">
        <span className="muted">Sessions last 12 hours.</span>
        <RollButton type="submit" className="btn-primary" text="Sign in" disabled={login.pending} />
      </div>
    </form>
  );
}
