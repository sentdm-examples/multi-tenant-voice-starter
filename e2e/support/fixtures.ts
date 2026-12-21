import { expect, type Locator, type Page, test as base } from '@playwright/test';
import type { TenantDetail } from '../../lib/client/types';
import { placeCall, type CallOptions, type PlacedCall } from './mock';
import { createTenant, deleteTenant, type NewTenantOptions } from './operator';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

interface Options {
  // Console errors the test expects, as patterns. Any other error or warning of the page fails the test.
  allowedConsole: RegExp[];
  // True for the one test that lets the voice client try its token exchange, which the suite answers itself.
  allowExternal: boolean;
}

interface Fixtures {
  // Makes a tenant through the operator API. Every tenant is deleted when the test ends.
  makeTenant: (options?: NewTenantOptions) => Promise<TenantDetail>;
  // Places a simulated call to the number of a tenant, through the mock.
  call: (tenant: Pick<TenantDetail, 'number'>, options?: CallOptions) => Promise<PlacedCall>;
  // The requests the page made to a host other than this machine. The suite answers them itself and never forwards them.
  external: string[];
  guard: undefined;
}

export const test = base.extend<Fixtures & Options>({
  allowedConsole: [[], { option: true }],
  allowExternal: [false, { option: true }],
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures a function needs from its first parameter, and this one needs none
  external: async ({}, use) => use([]),

  // Runs in every test: nothing leaves this machine, and a page that logs an error fails the test that opened it.
  guard: [
    async ({ context, page, external, allowedConsole, allowExternal }, use) => {
      await context.route(
        (url) => !LOCAL_HOSTS.has(url.hostname),
        async (route) => {
          const request = route.request();
          external.push(`${request.method()} ${request.url()}`);
          // The same answer the voice client got from api.sent.dm for the mock's token on 2026-12-17.
          if (new URL(request.url()).hostname === 'api.sent.dm') {
            await route.fulfill({ status: 401, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: '{"error":"unauthorized"}' });
          } else await route.abort('blockedbyclient');
        },
      );
      const problems: string[] = [];
      page.on('console', (message) => {
        if (message.type() !== 'error' && message.type() !== 'warning') return;
        const text = message.text();
        // Firefox warns when a page is left while its scripts still load, as after a redirect or a click on a link. It is not a fault of the page.
        if (message.type() === 'warning' && /Loading failed for the <script>|debugger eval code/.test(text)) return;
        if (!allowedConsole.some((pattern) => pattern.test(text))) problems.push(`${message.type()}: ${text}`);
      });
      page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
      await use(undefined);
      expect(problems, 'the page logged errors').toEqual([]);
      if (!allowExternal) expect(external, 'a request left this machine').toEqual([]);
    },
    { auto: true },
  ],

  makeTenant: async ({ request }, use) => {
    const made: TenantDetail[] = [];
    await use(async (options) => {
      const tenant = await createTenant(request, options);
      made.push(tenant);
      return tenant;
    });
    for (const tenant of made) await deleteTenant(request, tenant.id);
  },

  call: async ({ request }, use) => {
    await use((tenant, options) => {
      if (!tenant.number) throw new Error('The tenant has no number.');
      return placeCall(request, tenant.number, options);
    });
  },
});

export { expect };

// The tenant page, with the parts the specs read.
export class TenantPage {
  constructor(
    readonly page: Page,
    readonly tenant: Pick<TenantDetail, 'id' | 'name'>,
  ) {}

  async open(): Promise<this> {
    await this.page.goto(`/operator/tenants/${this.tenant.id}`);
    await expect(this.page.getByRole('heading', { level: 1, name: this.tenant.name })).toBeVisible();
    await expect(this.page.getByRole('heading', { name: /^Recent \d+ calls?$|^Recent calls?$/ })).toBeVisible();
    return this;
  }

  // The tile of the limits section that holds the live count, as text like "1 of 2".
  get liveTile(): Locator {
    return this.page.locator('.stat', { has: this.page.getByText('Live calls', { exact: true }) }).locator('dd');
  }

  get callTable(): Locator {
    return this.page.locator('table.table tbody tr');
  }

  // The rows of the call table that hold the text.
  rows(text: string | RegExp): Locator {
    return this.callTable.filter({ hasText: text });
  }

  get status(): Locator {
    return this.page.getByRole('status');
  }
}
