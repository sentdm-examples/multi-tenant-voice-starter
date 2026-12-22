import { randomBytes } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import type { CreateTenantInput, CreateTenantResult, TenantDetail } from '../../lib/client/types';

// The operator API, used to set a test up and to clean up after it. The request context has to hold the operator cookie.

export const uniqueName = (tag: string) => `E2E ${tag} ${randomBytes(3).toString('hex')}`.slice(0, 40);

export interface NewTenantOptions extends Partial<CreateTenantInput> {
  // A short label for the name, so a tenant in a failure report says which test made it.
  tag?: string;
}

export async function createTenant(request: APIRequestContext, options: NewTenantOptions = {}): Promise<TenantDetail> {
  const { tag = 'tenant', ...input } = options;
  const routing = input.routing ?? 'callback';
  const body: CreateTenantInput = {
    name: uniqueName(tag),
    routing,
    forwardNumber: '+12125550199',
    areaCode: '212',
    maxConcurrentCalls: 1,
    allowedCountries: ['US'],
    maxCallSeconds: 3600,
    ...input,
  };
  const response = await request.post('/api/operator/tenants', { data: body });
  if (response.status() !== 201) throw new Error(`Creating ${body.name} answered ${response.status()}: ${await response.text()}`);
  let tenant = ((await response.json()) as CreateTenantResult).tenant;
  // Sent moves a number to an agent on its own clock. A refresh reads where calls go now, as the demo does.
  if (routing === 'agent') tenant = await refreshTenant(request, tenant.id);
  return tenant;
}

export async function refreshTenant(request: APIRequestContext, id: string): Promise<TenantDetail> {
  const response = await request.post(`/api/operator/tenants/${id}/refresh`, { data: {} });
  if (!response.ok()) throw new Error(`Refreshing the tenant answered ${response.status()}: ${await response.text()}`);
  const body = (await response.json()) as TenantDetail | { tenant: TenantDetail };
  return 'tenant' in body ? body.tenant : body;
}

export async function getTenant(request: APIRequestContext, id: string): Promise<TenantDetail> {
  const response = await request.get(`/api/operator/tenants/${id}`);
  if (!response.ok()) throw new Error(`Reading the tenant answered ${response.status()}`);
  return (await response.json()) as TenantDetail;
}

export async function deleteTenant(request: APIRequestContext, id: string): Promise<void> {
  // The API wants a JSON content type on every write, a delete included.
  const response = await request.delete(`/api/operator/tenants/${id}`, { data: {} });
  if (!response.ok() && response.status() !== 404) throw new Error(`Deleting the tenant answered ${response.status()}: ${await response.text()}`);
}
