import type { Metadata } from 'next';
import { requireOperator } from '@/components/guards';
import { PageHead } from '@/components/Layout';
import { NewTenantView } from '@/components/NewTenantView';
import { OperatorShell } from '@/components/Shells';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'New tenant' };

export default async function NewTenantPage() {
  await requireOperator();
  return (
    <OperatorShell>
      <PageHead eyebrow="Operator" title="New tenant" lede="Creates a Sent sender profile, a voice agent or a callback, a phone number and the limits for its calls." />
      <NewTenantView />
    </OperatorShell>
  );
}
