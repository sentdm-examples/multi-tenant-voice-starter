import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { PostgresStore } from '../src/postgres-store';
import { ADDED_COLUMNS, schemaStatements } from '../src/sql-store';
import { SqliteStore } from '../src/sqlite-store';
import type { NewTenant } from '../src/store';
import { POSTGRES_URL } from './store-open';

// A database made by an earlier version has no decision_ms column. Opening it adds the column, keeps the rows, and the callback's
// timing then works on the old file.

const NOW = new Date('2026-12-15T12:00:00Z');
const tenant: NewTenant = {
  id: 'old-tenant',
  name: 'Old Tenant',
  billing: 'organization',
  routing: 'callback',
  greeting: null,
  websocketUrl: null,
  forwardNumber: '+12125550199',
  number: null,
  areaCode: null,
  maxConcurrentCalls: 2,
  allowedCountries: ['US'],
  maxCallSeconds: 3600,
};

// The schema as the first release created it: the current statements without the added columns.
const oldSchema = (dialect: 'sqlite' | 'postgres') =>
  schemaStatements(dialect)
    .filter((sql) => !sql.startsWith('ALTER TABLE'))
    .map((sql) => sql.replace(/\n\s+decision_ms INTEGER,/, ''));

test('the added columns are the ones the old schema below leaves out', () => {
  assert.deepEqual(ADDED_COLUMNS.map((c) => `${c.table}.${c.column}`), ['calls.decision_ms']);
  assert.ok(oldSchema('sqlite').every((sql) => !sql.includes('decision_ms')));
});

test('an SQLite file from an earlier version gets the column on open and keeps its calls', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-migrate-'));
  const path = join(dir, 'old.db');
  try {
    const old = new DatabaseSync(path);
    for (const statement of oldSchema('sqlite')) old.exec(statement);
    old.close();

    const store = new SqliteStore(path);
    await store.insertTenant(tenant, NOW);
    const admitted = await store.admitCall({ tenantId: tenant.id, callId: 'c1', number: '+12125550101', direction: 'inbound', peerCountry: 'US', peerMasked: null, now: NOW, staleAfterSeconds: 3900 }, () => ({ admit: true }));
    assert.equal(admitted.call.decisionMs, null);
    await store.recordDecisionMs(tenant.id, 'c1', 412.4);
    assert.equal((await store.getCall(tenant.id, 'c1'))?.decisionMs, 412);
    await store.close();

    // A second open of the migrated file changes nothing and does not fail on the column that is already there.
    const again = new SqliteStore(path);
    assert.equal((await again.getCall(tenant.id, 'c1'))?.decisionMs, 412);
    await again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the time is stored once, for a decided call of the tenant only', async () => {
  const store = new SqliteStore(':memory:');
  try {
    await store.insertTenant(tenant, NOW);
    const first = await store.admitCall({ tenantId: tenant.id, callId: 'c1', number: '+12125550101', direction: 'inbound', peerCountry: 'US', peerMasked: null, now: NOW, staleAfterSeconds: 3900 }, () => ({ admit: false, reason: 'concurrent_limit' }));
    assert.equal(first.call.decision, 'rejected');
    await store.recordDecisionMs('another-tenant', 'c1', 5);
    assert.equal((await store.getCall(tenant.id, 'c1'))?.decisionMs, null, 'another tenant cannot write it');
    await store.recordDecisionMs(tenant.id, 'c1', 7);
    await store.recordDecisionMs(tenant.id, 'c1', 900);
    assert.equal((await store.getCall(tenant.id, 'c1'))?.decisionMs, 7, 'the first decision keeps its time');
    await store.recordDecisionMs(tenant.id, 'missing', 1);
  } finally {
    await store.close();
  }
});

test('a Postgres database from an earlier version gets the column on connect', { skip: POSTGRES_URL === '' ? 'set TEST_DATABASE_URL to run the Postgres only tests' : false }, async () => {
  const first = await PostgresStore.connect(POSTGRES_URL);
  try {
    await first.backend.run('DROP TABLE IF EXISTS calls, tenants, seen_events, unattributed_events CASCADE');
    for (const statement of oldSchema('postgres')) await first.backend.run(statement);
  } finally {
    await first.close();
  }
  const store = await PostgresStore.connect(POSTGRES_URL);
  try {
    await store.insertTenant(tenant, NOW);
    await store.admitCall({ tenantId: tenant.id, callId: 'c1', number: '+12125550101', direction: 'inbound', peerCountry: 'US', peerMasked: null, now: NOW, staleAfterSeconds: 3900 }, () => ({ admit: true }));
    await store.recordDecisionMs(tenant.id, 'c1', 33);
    assert.equal((await store.getCall(tenant.id, 'c1'))?.decisionMs, 33);
  } finally {
    await store.close();
  }
});
