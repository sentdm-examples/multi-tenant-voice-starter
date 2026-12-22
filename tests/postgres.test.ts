import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPostgresSchema, PostgresStore } from '../src/postgres-store';
import type { AdmitInput, NewTenant, Store } from '../src/store';
import { POSTGRES_URL } from './store-open';

// These run only against a real Postgres database (TEST_DATABASE_URL). They check what SQLite cannot: that the per tenant lock holds
// across two separate connection pools, which is what several instances of the app behind one database look like.

const NOW = new Date('2026-12-15T12:00:00Z');
const skip = POSTGRES_URL === '' ? 'set TEST_DATABASE_URL to run the Postgres only tests' : false;

const tenant: NewTenant = {
  id: 'pg-tenant',
  name: 'Postgres Tenant',
  billing: 'organization',
  routing: 'callback',
  greeting: null,
  websocketUrl: null,
  forwardNumber: '+12125550199',
  number: null,
  areaCode: null,
  maxConcurrentCalls: 3,
  allowedCountries: ['US'],
  maxCallSeconds: 3600,
};

const admission = (callId: string): AdmitInput => ({
  tenantId: tenant.id,
  callId,
  number: '+12125550101',
  direction: 'inbound',
  peerCountry: 'US',
  peerMasked: null,
  now: NOW,
  staleAfterSeconds: 3900,
});

test('two instances racing for the last slots admit exactly the limit', { skip }, async () => {
  const first: Store = await PostgresStore.connect(POSTGRES_URL);
  const second: Store = await PostgresStore.connect(POSTGRES_URL);
  try {
    await (first as PostgresStore).backend.run('TRUNCATE calls, tenants, seen_events, unattributed_events');
    await first.insertTenant(tenant, NOW);
    const decide = (live: number) => (live >= 3 ? ({ admit: false, reason: 'concurrent_limit' } as const) : ({ admit: true } as const));
    const results = await Promise.all(Array.from({ length: 24 }, (_, i) => (i % 2 === 0 ? first : second).admitCall(admission(`race-${i}`), decide)));
    assert.equal(results.filter((r) => r.call.decision === 'admitted').length, 3);
    assert.equal(await second.countLive(tenant.id, NOW, 3900), 3);
  } finally {
    await first.close();
    await second.close();
  }
});

test('the same event delivered to two instances at once is applied once', { skip }, async () => {
  const first: Store = await PostgresStore.connect(POSTGRES_URL);
  const second: Store = await PostgresStore.connect(POSTGRES_URL);
  try {
    await (first as PostgresStore).backend.run('TRUNCATE calls, tenants, seen_events, unattributed_events');
    await first.insertTenant(tenant, NOW);
    const event = { event: 'call.completed', callId: 'dup-1', number: '+12125550101', mode: null, agentId: null, occurredAt: NOW.toISOString(), durationSeconds: 60, price: 0.5, reason: null };
    const outcomes = await Promise.all([first.applyCallEvent('evt-x', tenant.id, event, NOW), second.applyCallEvent('evt-x', tenant.id, event, NOW), first.applyCallEvent('evt-x', tenant.id, event, NOW), second.applyCallEvent('evt-x', tenant.id, event, NOW)]);
    assert.deepEqual(outcomes.slice().sort(), ['applied', 'duplicate', 'duplicate', 'duplicate']);
    assert.equal((await first.usage(tenant.id, new Date(0))).price, 0.5);
  } finally {
    await first.close();
    await second.close();
  }
});

// These two need no database. They pin how the schema is created, because a session scoped advisory lock leaked behind the PgBouncer
// of a pooled Neon address on 2026-12-16 and then blocked every later start of the app, including its health check.
function recordingPool(failOn?: RegExp) {
  const queries: string[] = [];
  let released = 0;
  return {
    queries,
    released: () => released,
    pool: {
      connect: async () => ({
        query: async (sql: string) => {
          queries.push(sql.trim().replace(/\s+/g, ' ').slice(0, 60));
          if (failOn?.test(sql)) throw new Error('boom');
          return {};
        },
        release: () => {
          released += 1;
        },
      }),
    },
  };
}

test('the schema is created in one transaction under a transaction scoped lock, never a session lock', async () => {
  const recorded = recordingPool();
  await createPostgresSchema(recorded.pool);
  assert.equal(recorded.queries[0], 'BEGIN');
  assert.match(recorded.queries[1] ?? '', /^SELECT pg_advisory_xact_lock\(\$1\)$/);
  assert.equal(recorded.queries.at(-1), 'COMMIT');
  assert.ok(recorded.queries.slice(2, -1).every((sql) => /^(CREATE (TABLE|INDEX) IF NOT EXISTS|ALTER TABLE \w+ ADD COLUMN IF NOT EXISTS)/.test(sql)));
  assert.ok(!recorded.queries.some((sql) => /pg_advisory_(un)?lock\(/.test(sql)));
  assert.equal(recorded.released(), 1);
});

test('a failed schema statement rolls back, releases the connection and fails the start', async () => {
  const recorded = recordingPool(/CREATE INDEX/);
  await assert.rejects(createPostgresSchema(recorded.pool), /boom/);
  assert.equal(recorded.queries.at(-1), 'ROLLBACK');
  assert.ok(!recorded.queries.includes('COMMIT'));
  assert.equal(recorded.released(), 1);
});
