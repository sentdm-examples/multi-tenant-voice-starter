import type { ApiErrorBody, TenantDetail } from './types';

const asRecord = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});
const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly fix: string | undefined;
  readonly body: Partial<ApiErrorBody> & Record<string, unknown>;

  constructor(status: number, body: unknown) {
    const fields = asRecord(body);
    super(text(fields.error) ?? `The request failed (${status}).`);
    this.name = 'ApiError';
    this.status = status;
    this.code = text(fields.code);
    this.fix = text(fields.fix);
    this.body = fields;
  }
}

// A create that failed halfway answers with the error and the tenant it left behind, so the page can offer a retry.
export function failedTenantOf(error: unknown): TenantDetail | null {
  if (!(error instanceof ApiError)) return null;
  const tenant = asRecord(error.body.tenant);
  return typeof tenant.id === 'string' ? (tenant as unknown as TenantDetail) : null;
}

// Where a request that answered 401 sends the browser, or null when the 401 is an answer to the sign in itself.
export function expiredSessionTarget(path: string): string | null {
  if (path === '/api/operator/login') return null;
  return path.startsWith('/api/operator/') ? '/operator?expired=1' : null;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      cache: 'no-store',
      ...(method !== 'GET' && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.body ?? {}) }),
    });
  } catch {
    throw new Error('Cannot reach the server. Check the connection and try again.');
  }
  const body: unknown = await response.json().catch(() => ({}));
  if (response.status === 401) {
    const target = expiredSessionTarget(path);
    if (target) window.location.href = target;
  }
  if (!response.ok) throw new ApiError(response.status, body);
  return body as T;
}
