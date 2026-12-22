import type { CreateTenantInput } from '../lib/client/types';

// Fictional tenants for the offline demo. The numbers use the 555 01xx range that is reserved for fiction, with real area codes
// so that each number resolves to a country. They are not real businesses and none of the numbers can be dialed.

export interface DemoTenant {
  input: CreateTenantInput;
  blurb: string;
}

export const DEMO_TENANTS: readonly DemoTenant[] = [
  {
    input: {
      name: 'Maple Street Dental',
      routing: 'agent',
      greeting: 'Maple Street Dental, how can I help?',
      forwardNumber: '+12125550199',
      areaCode: '212',
      maxConcurrentCalls: 2,
      allowedCountries: ['US', 'CA'],
      maxCallSeconds: 1800,
    },
    blurb: 'A voice agent answers. Sent holds the limits on the agent.',
  },
  {
    input: {
      name: 'Lakeside Fitness',
      routing: 'callback',
      forwardNumber: '+13125550150',
      areaCode: '312',
      maxConcurrentCalls: 1,
      allowedCountries: ['US'],
      maxCallSeconds: 900,
    },
    blurb: 'This app answers each call and rings the front desk. This app holds the limits.',
  },
  {
    input: {
      name: 'Harbor Realty',
      routing: 'callback',
      forwardNumber: '+16175550160',
      areaCode: '617',
      maxConcurrentCalls: 3,
      allowedCountries: ['US', 'GB'],
      maxCallSeconds: 1800,
    },
    blurb: 'This app answers. Callers from the US and the UK are allowed.',
  },
];

export interface DemoCall {
  tenant: string;
  label: string;
  peer: string | null;
  direction?: 'inbound' | 'outbound';
  durationMs: number;
  // Delivers each webhook of the call twice, as a retry would.
  duplicate?: boolean;
  // Wait for the answer of this call before placing the next one.
  after?: boolean;
}

// What happens in the demo, in order. Calls with `after` false are placed together.
export const DEMO_CALLS: readonly DemoCall[] = [
  { tenant: 'Maple Street Dental', label: 'caller in New York', peer: '+12125550142', durationMs: 22_000 },
  { tenant: 'Maple Street Dental', label: 'caller in Toronto', peer: '+14165550142', durationMs: 22_000 },
  { tenant: 'Maple Street Dental', label: 'third caller at the limit of 2', peer: '+12125550143', durationMs: 22_000 },
  { tenant: 'Lakeside Fitness', label: 'member in Chicago', peer: '+13125550142', durationMs: 18_000 },
  { tenant: 'Lakeside Fitness', label: 'second caller at the limit of 1', peer: '+13125550143', durationMs: 18_000 },
  { tenant: 'Lakeside Fitness', label: 'caller in London, not in the list', peer: '+442079460123', durationMs: 18_000 },
  { tenant: 'Harbor Realty', label: 'buyer in London', peer: '+442079460123', durationMs: 12_000, duplicate: true },
  { tenant: 'Harbor Realty', label: 'caller in Paris, not in the list', peer: '+33199001234', durationMs: 12_000 },
  { tenant: 'Harbor Realty', label: 'caller who hides the number', peer: null, durationMs: 12_000 },
];
