import 'server-only';
import { redirect } from 'next/navigation';
import { operatorSession } from '@/src/next-auth';

export async function requireOperator(): Promise<void> {
  const { signedIn } = await operatorSession();
  if (!signedIn) redirect('/operator');
}
