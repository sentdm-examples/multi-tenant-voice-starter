'use client';

import { CreateTenantForm } from './CreateTenantForm';
import { ConfigGate } from './Shell';

// ConfigGate takes a function as its child, and a function cannot cross from a server page into a client component.
export function NewTenantView() {
  return <ConfigGate>{(config) => <CreateTenantForm config={config} />}</ConfigGate>;
}
