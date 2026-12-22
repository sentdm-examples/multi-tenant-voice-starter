import 'server-only';
import { cookies } from 'next/headers';
import { getRuntime } from './runtime';
import { OPERATOR_COOKIE } from './sessions';

// Used by server components to decide what to render or where to redirect.
export async function operatorSession(): Promise<{ signedIn: boolean }> {
  const { sessions } = await getRuntime();
  const value = (await cookies()).get(OPERATOR_COOKIE)?.value;
  return { signedIn: sessions.readOperator(value ? `${OPERATOR_COOKIE}=${value}` : null, Date.now()) };
}
