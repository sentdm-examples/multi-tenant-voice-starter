import type { RejectReason } from './policy';
import {
  type AdmitInput,
  type Admission,
  type CallDirection,
  type CallEvent,
  type CallRow,
  type CallStatus,
  type Decide,
  DuplicateError,
  EMPTY_USAGE,
  type EventOutcome,
  isUniqueViolation,
  type NewTenant,
  type SentCallRecord,
  type Store,
  type TenantPatch,
  type TenantRow,
  type TenantUsage,
  type UnattributedEvent,
} from './store';

// One implementation of the Store interface for both databases. The SQL is the common subset of SQLite
// and Postgres, written with `?` placeholders. Each backend only supplies the connection, the transaction
// handling and the schema, so the two cannot drift apart.

export interface Db {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  // Returns the number of rows changed.
  run(sql: string, params?: unknown[]): Promise<number>;
}

export interface Tx extends Db {
  // Serializes transactions that name the same key until this one ends. SQLite runs transactions one at a time already.
  lock(key: string): Promise<void>;
}

export interface Backend extends Db {
  transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export const EVENT_RETENTION_MS = 30 * 24 * 60 * 60_000;
export const UNATTRIBUTED_KEEP = 500;
export const UNATTRIBUTED_BODY_CHARS = 20_000;

export type Dialect = 'sqlite' | 'postgres';

// Columns added after the first release. CREATE TABLE IF NOT EXISTS leaves a table that exists as it is, so a database made by an
// earlier version gets each of these here: Postgres in the schema statements below, SQLite when the file is opened
// (SQLite has no ADD COLUMN IF NOT EXISTS, so the SQLite backend reads the table's columns first).
export const ADDED_COLUMNS: readonly { table: string; column: string; type: string }[] = [{ table: 'calls', column: 'decision_ms', type: 'INTEGER' }];

export function schemaStatements(dialect: Dialect): string[] {
  const pg = dialect === 'postgres';
  // Byte order comparison keeps ISO timestamps and ids sorting the same way on both databases.
  const text = pg ? 'TEXT COLLATE "C"' : 'TEXT';
  return [
    `CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      failure_reason TEXT,
      billing TEXT NOT NULL,
      profile_id TEXT UNIQUE,
      routing TEXT NOT NULL,
      agent_id TEXT,
      greeting TEXT,
      websocket_url TEXT,
      forward_number TEXT,
      number TEXT UNIQUE,
      area_code TEXT,
      number_status TEXT,
      routes_to TEXT,
      callback_secret TEXT,
      max_concurrent_calls INTEGER NOT NULL,
      allowed_countries TEXT,
      max_call_seconds INTEGER NOT NULL,
      limits_synced_at TEXT,
      limits_error TEXT,
      suspended INTEGER NOT NULL DEFAULT 0,
      create_attempts INTEGER NOT NULL DEFAULT 0,
      created_at ${text} NOT NULL,
      updated_at ${text} NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS calls (
      id ${text} PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants (id),
      number TEXT NOT NULL,
      direction TEXT,
      mode TEXT,
      agent_id TEXT,
      peer_country TEXT,
      peer_masked TEXT,
      status TEXT NOT NULL,
      decision TEXT,
      decision_reason TEXT,
      decision_ms INTEGER,
      failure_reason TEXT,
      agent_connected INTEGER NOT NULL DEFAULT 0,
      duration_seconds INTEGER,
      price DOUBLE PRECISION,
      started_at ${text} NOT NULL,
      updated_at ${text} NOT NULL,
      ended_at ${text}
    )`,
    'CREATE INDEX IF NOT EXISTS calls_tenant_log ON calls (tenant_id, started_at DESC, id DESC)',
    'CREATE INDEX IF NOT EXISTS calls_tenant_live ON calls (tenant_id, status, updated_at)',
    'CREATE TABLE IF NOT EXISTS seen_events (event_id TEXT PRIMARY KEY, seen_at TEXT NOT NULL)',
    `CREATE TABLE IF NOT EXISTS unattributed_events (
      id ${pg ? 'BIGSERIAL' : 'INTEGER'} PRIMARY KEY${pg ? '' : ' AUTOINCREMENT'},
      event_id TEXT NOT NULL,
      account_id TEXT,
      event TEXT NOT NULL,
      received_at TEXT NOT NULL,
      reason TEXT NOT NULL,
      body TEXT NOT NULL
    )`,
    ...(pg ? ADDED_COLUMNS.map(({ table, column, type }) => `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${type}`) : []),
  ];
}

export const normalizeKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

interface TenantDb {
  id: string;
  name: string;
  status: TenantRow['status'];
  failure_reason: string | null;
  billing: TenantRow['billing'];
  profile_id: string | null;
  routing: TenantRow['routing'];
  agent_id: string | null;
  greeting: string | null;
  websocket_url: string | null;
  forward_number: string | null;
  number: string | null;
  area_code: string | null;
  number_status: string | null;
  routes_to: string | null;
  callback_secret: string | null;
  max_concurrent_calls: number | string;
  allowed_countries: string | null;
  max_call_seconds: number | string;
  limits_synced_at: string | null;
  limits_error: string | null;
  suspended: number | string;
  create_attempts: number | string;
  created_at: string;
  updated_at: string;
}

interface CallDb {
  id: string;
  tenant_id: string;
  number: string;
  direction: CallDirection | null;
  mode: string | null;
  agent_id: string | null;
  peer_country: string | null;
  peer_masked: string | null;
  status: CallStatus;
  decision: 'admitted' | 'rejected' | null;
  decision_reason: RejectReason | null;
  decision_ms: number | string | null;
  failure_reason: string | null;
  agent_connected: number | string;
  duration_seconds: number | string | null;
  price: number | string | null;
  started_at: string;
  updated_at: string;
  ended_at: string | null;
}

const countries = (raw: string | null): string[] | null => {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string') ? parsed : null;
  } catch {
    return null;
  }
};

const toTenant = (r: TenantDb): TenantRow => ({
  id: r.id,
  name: r.name,
  status: r.status,
  failureReason: r.failure_reason,
  billing: r.billing,
  profileId: r.profile_id,
  routing: r.routing,
  agentId: r.agent_id,
  greeting: r.greeting,
  websocketUrl: r.websocket_url,
  forwardNumber: r.forward_number,
  number: r.number,
  areaCode: r.area_code,
  numberStatus: r.number_status,
  routesTo: r.routes_to,
  callbackSecret: r.callback_secret,
  maxConcurrentCalls: Number(r.max_concurrent_calls),
  allowedCountries: countries(r.allowed_countries),
  maxCallSeconds: Number(r.max_call_seconds),
  limitsSyncedAt: r.limits_synced_at,
  limitsError: r.limits_error,
  suspended: Number(r.suspended) === 1,
  createAttempts: Number(r.create_attempts),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toCall = (r: CallDb): CallRow => ({
  id: r.id,
  tenantId: r.tenant_id,
  number: r.number,
  direction: r.direction,
  mode: r.mode,
  agentId: r.agent_id,
  peerCountry: r.peer_country,
  peerMasked: r.peer_masked,
  status: r.status,
  decision: r.decision,
  decisionReason: r.decision_reason,
  decisionMs: r.decision_ms === null ? null : Number(r.decision_ms),
  failureReason: r.failure_reason,
  agentConnected: Number(r.agent_connected) === 1,
  durationSeconds: r.duration_seconds === null ? null : Number(r.duration_seconds),
  price: r.price === null ? null : Number(r.price),
  startedAt: r.started_at,
  updatedAt: r.updated_at,
  endedAt: r.ended_at,
});

// Sums of floating point prices pick up binary noise, so they are rounded to micro units.
const money = (value: number | string) => Math.round(Number(value) * 1e6) / 1e6;

interface UsageDb {
  tenant_id?: string;
  calls: number | string;
  completed: number | string;
  failed: number | string;
  rejected: number | string;
  limit_hits: number | string;
  account_cap_hits: number | string;
  seconds: number | string;
  price: number | string;
}

const toUsage = (r: UsageDb): TenantUsage => ({
  calls: Number(r.calls),
  completed: Number(r.completed),
  failed: Number(r.failed),
  rejected: Number(r.rejected),
  limitHits: Number(r.limit_hits),
  accountCapHits: Number(r.account_cap_hits),
  seconds: Number(r.seconds),
  price: money(r.price),
});

const USAGE_COLUMNS = `
  COUNT(*) AS calls,
  COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed,
  COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
  COALESCE(SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END), 0) AS rejected,
  COALESCE(SUM(CASE WHEN decision_reason IN ('concurrent_limit', 'country_not_allowed') OR failure_reason = 'agent_busy' THEN 1 ELSE 0 END), 0) AS limit_hits,
  COALESCE(SUM(CASE WHEN failure_reason = 'concurrent_call_limit' THEN 1 ELSE 0 END), 0) AS account_cap_hits,
  COALESCE(SUM(duration_seconds), 0) AS seconds,
  COALESCE(SUM(price), 0) AS price`;

// A call only moves forward: initiated, then answered, then one final state. The first final state stays.
const RANK: Record<CallStatus, number> = { initiated: 1, answered: 2, completed: 3, failed: 3, rejected: 3 };
export const isFinal = (status: CallStatus) => RANK[status] === 3;

const COLUMN: Record<keyof TenantPatch, string> = {
  status: 'status',
  failureReason: 'failure_reason',
  profileId: 'profile_id',
  agentId: 'agent_id',
  greeting: 'greeting',
  websocketUrl: 'websocket_url',
  forwardNumber: 'forward_number',
  number: 'number',
  numberStatus: 'number_status',
  routesTo: 'routes_to',
  callbackSecret: 'callback_secret',
  maxConcurrentCalls: 'max_concurrent_calls',
  allowedCountries: 'allowed_countries',
  maxCallSeconds: 'max_call_seconds',
  limitsSyncedAt: 'limits_synced_at',
  limitsError: 'limits_error',
  suspended: 'suspended',
  createAttempts: 'create_attempts',
};

const duplicateField = (err: unknown): DuplicateError['field'] | undefined => {
  if (!isUniqueViolation(err)) return undefined;
  const detail = `${(err as Error).message} ${(err as { constraint?: string }).constraint ?? ''}`;
  if (detail.includes('profile_id')) return 'profile';
  if (detail.includes('name_key')) return 'name';
  if (detail.includes('number')) return 'number';
  return undefined;
};

const lockKey = (tenantId: string) => `tenant:${tenantId}`;
const cutoff = (now: Date, seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();

export class SqlStore implements Store {
  constructor(readonly backend: Backend) {}

  async insertTenant(input: NewTenant, now: Date): Promise<TenantRow> {
    const at = now.toISOString();
    try {
      await this.backend.run(
        `INSERT INTO tenants (id, name, name_key, status, billing, routing, greeting, websocket_url, forward_number, number, area_code,
           max_concurrent_calls, allowed_countries, max_call_seconds, create_attempts, created_at, updated_at)
         VALUES (?, ?, ?, 'provisioning', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [
          input.id,
          input.name.trim().replace(/\s+/g, ' '),
          normalizeKey(input.name),
          input.billing,
          input.routing,
          input.greeting,
          input.websocketUrl,
          input.forwardNumber,
          input.number,
          input.areaCode,
          input.maxConcurrentCalls,
          input.allowedCountries === null ? null : JSON.stringify(input.allowedCountries),
          input.maxCallSeconds,
          at,
          at,
        ],
      );
    } catch (err) {
      const field = duplicateField(err);
      throw field ? new DuplicateError(field) : err;
    }
    return (await this.getTenant(input.id)) as TenantRow;
  }

  async getTenant(id: string) {
    const [row] = await this.backend.query<TenantDb>('SELECT * FROM tenants WHERE id = ?', [id]);
    return row && toTenant(row);
  }

  async getTenantByProfile(profileId: string) {
    const [row] = await this.backend.query<TenantDb>('SELECT * FROM tenants WHERE profile_id = ?', [profileId]);
    return row && toTenant(row);
  }

  async getTenantByNumber(number: string) {
    const [row] = await this.backend.query<TenantDb>('SELECT * FROM tenants WHERE number = ?', [number]);
    return row && toTenant(row);
  }

  async listTenants() {
    const rows = await this.backend.query<TenantDb>('SELECT * FROM tenants ORDER BY created_at ASC, id ASC');
    return rows.map(toTenant);
  }

  async updateTenant(id: string, patch: TenantPatch, now: Date) {
    const entries = (Object.entries(patch) as [keyof TenantPatch, unknown][]).filter(([key, value]) => key in COLUMN && value !== undefined);
    const sets = entries.map(([key]) => `${COLUMN[key]} = ?`);
    const values = entries.map(([key, value]) => {
      if (key === 'allowedCountries') return value === null ? null : JSON.stringify(value);
      if (key === 'suspended') return value ? 1 : 0;
      return value;
    });
    try {
      await this.backend.run(`UPDATE tenants SET ${[...sets, 'updated_at = ?'].join(', ')} WHERE id = ?`, [...values, now.toISOString(), id]);
    } catch (err) {
      const field = duplicateField(err);
      throw field ? new DuplicateError(field) : err;
    }
    return this.getTenant(id);
  }

  async deleteTenant(id: string) {
    return this.backend.transaction(async (tx) => {
      await tx.run('DELETE FROM calls WHERE tenant_id = ?', [id]);
      return (await tx.run('DELETE FROM tenants WHERE id = ?', [id])) > 0;
    });
  }

  async admitCall(input: AdmitInput, decide: Decide): Promise<Admission> {
    const at = input.now.toISOString();
    return this.backend.transaction(async (tx) => {
      await tx.lock(lockKey(input.tenantId));
      const [existing] = await tx.query<CallDb>('SELECT * FROM calls WHERE id = ?', [input.callId]);
      // A call id belongs to one tenant. A question that names another tenant's call id is refused, never merged.
      if (existing && existing.tenant_id !== input.tenantId) throw new DuplicateError('call');
      if (existing?.decision) return { call: toCall(existing), replay: true };

      const [{ live } = { live: 0 }] = await tx.query<{ live: number | string }>(
        `SELECT COUNT(*) AS live FROM calls WHERE tenant_id = ? AND status IN ('initiated', 'answered') AND updated_at >= ? AND id <> ?`,
        [input.tenantId, cutoff(input.now, input.staleAfterSeconds), input.callId],
      );
      const verdict = decide(Number(live));
      const decision = verdict.admit ? 'admitted' : 'rejected';
      const reason = verdict.admit ? null : verdict.reason;
      if (existing) {
        // The call.initiated webhook can arrive before the question. The row is there, without a decision.
        const status: CallStatus = verdict.admit ? existing.status : 'rejected';
        await tx.run(
          `UPDATE calls SET direction = ?, peer_country = ?, peer_masked = ?, decision = ?, decision_reason = ?, status = ?, updated_at = ?${verdict.admit ? '' : ', ended_at = ?'}
           WHERE id = ? AND tenant_id = ?`,
          [input.direction, input.peerCountry, input.peerMasked, decision, reason, status, at, ...(verdict.admit ? [] : [at]), input.callId, input.tenantId],
        );
      } else {
        await tx.run(
          `INSERT INTO calls (id, tenant_id, number, direction, peer_country, peer_masked, status, decision, decision_reason, started_at, updated_at, ended_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            input.callId,
            input.tenantId,
            input.number,
            input.direction,
            input.peerCountry,
            input.peerMasked,
            verdict.admit ? 'initiated' : 'rejected',
            decision,
            reason,
            at,
            at,
            verdict.admit ? null : at,
          ],
        );
      }
      const [row] = await tx.query<CallDb>('SELECT * FROM calls WHERE id = ? AND tenant_id = ?', [input.callId, input.tenantId]);
      return { call: toCall(row as CallDb), replay: false };
    });
  }

  async recordDecisionMs(tenantId: string, callId: string, milliseconds: number) {
    // The first decision of a call keeps its time: Sent's retry of a question gets the same answer and is not measured again.
    await this.backend.run('UPDATE calls SET decision_ms = ? WHERE id = ? AND tenant_id = ? AND decision IS NOT NULL AND decision_ms IS NULL', [Math.max(0, Math.round(milliseconds)), callId, tenantId]);
  }

  async applyCallEvent(eventId: string, tenantId: string, event: CallEvent, now: Date): Promise<EventOutcome> {
    const at = now.toISOString();
    return this.backend.transaction(async (tx) => {
      await tx.lock(lockKey(tenantId));
      const inserted = await tx.run('INSERT INTO seen_events (event_id, seen_at) VALUES (?, ?) ON CONFLICT (event_id) DO NOTHING', [eventId, at]);
      if (inserted === 0) return 'duplicate';

      const [existing] = await tx.query<CallDb>('SELECT * FROM calls WHERE id = ?', [event.callId]);
      // A call id belongs to one tenant. An event for an id another tenant holds is dropped, never merged.
      if (existing && existing.tenant_id !== tenantId) return 'applied';
      const kind = event.event;
      if (!existing) {
        if (kind === 'call.recording_ready') return 'applied';
        const status: CallStatus = kind === 'call.completed' ? 'completed' : kind === 'call.failed' ? 'failed' : kind === 'call.initiated' ? 'initiated' : 'answered';
        const final = status === 'completed' || status === 'failed';
        await tx.run(
          `INSERT INTO calls (id, tenant_id, number, mode, agent_id, status, failure_reason, agent_connected, duration_seconds, price, started_at, updated_at, ended_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            event.callId,
            tenantId,
            event.number,
            event.mode,
            event.agentId,
            status,
            kind === 'call.failed' ? event.reason : null,
            kind === 'call.agent_connected' ? 1 : 0,
            event.durationSeconds,
            event.price,
            event.occurredAt,
            at,
            final ? event.occurredAt : null,
          ],
        );
        return 'applied';
      }

      const current = existing.status;
      let next: CallStatus = current;
      if (kind === 'call.initiated') next = current;
      else if (kind === 'call.answered' || kind === 'call.agent_connected') next = RANK[current] < RANK.answered ? 'answered' : current;
      else if (kind === 'call.completed') next = isFinal(current) ? current : 'completed';
      else if (kind === 'call.failed') next = isFinal(current) ? current : 'failed';
      const becameFinal = isFinal(next) && !isFinal(current);
      const sets: string[] = ['status = ?', 'updated_at = ?', 'mode = COALESCE(mode, ?)', 'agent_id = COALESCE(agent_id, ?)'];
      const params: unknown[] = [next, at, event.mode, event.agentId];
      if (kind === 'call.agent_connected') sets.push('agent_connected = 1');
      if (kind === 'call.completed') {
        // Duration and price fill in whatever the final state is, so a completed event that follows a final one still adds its price.
        sets.push('duration_seconds = COALESCE(duration_seconds, ?)', 'price = COALESCE(price, ?)');
        params.push(event.durationSeconds, event.price);
      }
      if (kind === 'call.failed' && next === 'failed') {
        sets.push('failure_reason = COALESCE(failure_reason, ?)');
        params.push(event.reason);
      }
      if (becameFinal) {
        sets.push('ended_at = ?');
        params.push(event.occurredAt);
      }
      await tx.run(`UPDATE calls SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`, [...params, event.callId, tenantId]);
      return 'applied';
    });
  }

  async countLive(tenantId: string, now: Date, staleAfterSeconds: number) {
    const [row] = await this.backend.query<{ live: number | string }>(
      `SELECT COUNT(*) AS live FROM calls WHERE tenant_id = ? AND status IN ('initiated', 'answered') AND updated_at >= ?`,
      [tenantId, cutoff(now, staleAfterSeconds)],
    );
    return Number(row?.live ?? 0);
  }

  async settleUnlisted(tenantId: string, scope: { number: string; listedIds: string[]; coveredFrom: string | null; olderThan: Date }, now: Date) {
    const at = now.toISOString();
    return this.backend.transaction(async (tx) => {
      await tx.lock(lockKey(tenantId));
      const candidates = await tx.query<{ id: string; started_at: string }>(
        `SELECT id, started_at FROM calls WHERE tenant_id = ? AND number = ? AND status IN ('initiated', 'answered') AND started_at < ?`,
        [tenantId, scope.number, scope.olderThan.toISOString()],
      );
      const listed = new Set(scope.listedIds);
      let closed = 0;
      for (const call of candidates) {
        if (listed.has(call.id)) continue;
        if (scope.coveredFrom !== null && call.started_at < scope.coveredFrom) continue;
        closed += await tx.run(
          `UPDATE calls SET status = 'failed', failure_reason = COALESCE(failure_reason, 'lost_track'), ended_at = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ? AND status IN ('initiated', 'answered')`,
          [at, at, call.id, tenantId],
        );
      }
      return closed;
    });
  }

  async liveByTenant(now: Date) {
    const tenants = await this.backend.query<{ id: string; max_call_seconds: number | string }>('SELECT id, max_call_seconds FROM tenants');
    const live = new Map<string, number>();
    for (const tenant of tenants) live.set(tenant.id, await this.countLive(tenant.id, now, Number(tenant.max_call_seconds) + 300));
    return live;
  }

  async listCalls(tenantId: string, options: { limit: number; status?: CallStatus }) {
    const filter = options.status ? ' AND status = ?' : '';
    const rows = await this.backend.query<CallDb>(
      `SELECT * FROM calls WHERE tenant_id = ?${filter} ORDER BY started_at DESC, id DESC LIMIT ?`,
      [tenantId, ...(options.status ? [options.status] : []), options.limit],
    );
    return rows.map(toCall);
  }

  async getCall(tenantId: string, callId: string) {
    const [row] = await this.backend.query<CallDb>('SELECT * FROM calls WHERE id = ? AND tenant_id = ?', [callId, tenantId]);
    return row && toCall(row);
  }

  async upsertSentCalls(tenantId: string, records: SentCallRecord[], now: Date) {
    const at = now.toISOString();
    let changed = 0;
    for (const original of records) {
      // Sent documents `ended_at` as null while a call is live, so a record with an end time is over whatever its status reads.
      const record = original.endedAt !== null && !isFinal(original.status) ? { ...original, status: (original.failureReason ? 'failed' : 'completed') as CallStatus } : original;
      changed += await this.backend.transaction(async (tx) => {
        await tx.lock(lockKey(tenantId));
        const [existing] = await tx.query<CallDb>('SELECT * FROM calls WHERE id = ?', [record.id]);
        if (existing && existing.tenant_id !== tenantId) return 0;
        if (!existing) {
          await tx.run(
            `INSERT INTO calls (id, tenant_id, number, direction, mode, agent_id, peer_country, peer_masked, status, failure_reason, duration_seconds, price, started_at, updated_at, ended_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              record.id, tenantId, record.number, record.direction, record.mode, record.agentId, record.peerCountry, record.peerMasked, record.status,
              record.failureReason, record.durationSeconds, record.price, record.startedAt, at, record.endedAt,
            ],
          );
          return 1;
        }
        // Sent's record is the source of truth for the state, so a live call that Sent shows as ended stops counting.
        // A call this app rejected stays rejected, because Sent reports that as failed with reason rejected.
        const status: CallStatus = existing.status === 'rejected' ? 'rejected' : isFinal(existing.status) && !isFinal(record.status) ? existing.status : record.status;
        // A call Sent still lists as live, with nothing new in it, must not look freshly updated: `updated_at` is what ends the count of a
        // call whose end event never came, so reading it again at Sent would keep a dead call counted for as long as someone reconciles.
        const progressed = status !== existing.status || (record.endedAt !== null && existing.ended_at === null);
        await tx.run(
          `UPDATE calls SET status = ?, direction = COALESCE(direction, ?), mode = COALESCE(mode, ?), agent_id = COALESCE(agent_id, ?),
             peer_country = COALESCE(peer_country, ?), peer_masked = COALESCE(peer_masked, ?), failure_reason = COALESCE(failure_reason, ?),
             duration_seconds = COALESCE(duration_seconds, ?), price = COALESCE(price, ?), ended_at = COALESCE(ended_at, ?), updated_at = ?
           WHERE id = ? AND tenant_id = ?`,
          [status, record.direction, record.mode, record.agentId, record.peerCountry, record.peerMasked, record.failureReason, record.durationSeconds, record.price, record.endedAt, progressed ? at : existing.updated_at, record.id, tenantId],
        );
        return 1;
      });
    }
    return changed;
  }

  async usage(tenantId: string, since: Date) {
    const [row] = await this.backend.query<UsageDb>(`SELECT ${USAGE_COLUMNS} FROM calls WHERE tenant_id = ? AND started_at >= ?`, [tenantId, since.toISOString()]);
    return row ? toUsage(row) : { ...EMPTY_USAGE };
  }

  async usageByTenant(since: Date) {
    const rows = await this.backend.query<UsageDb & { tenant_id: string }>(
      `SELECT tenant_id, ${USAGE_COLUMNS} FROM calls WHERE started_at >= ? GROUP BY tenant_id`,
      [since.toISOString()],
    );
    return new Map(rows.map((row) => [row.tenant_id, toUsage(row)]));
  }

  async recordUnattributed(entry: UnattributedEvent) {
    await this.backend.transaction(async (tx) => {
      await tx.run('INSERT INTO unattributed_events (event_id, account_id, event, received_at, reason, body) VALUES (?, ?, ?, ?, ?, ?)', [
        entry.eventId,
        entry.accountId,
        entry.event,
        entry.receivedAt,
        entry.reason,
        entry.body.slice(0, UNATTRIBUTED_BODY_CHARS),
      ]);
      await tx.run(`DELETE FROM unattributed_events WHERE id NOT IN (SELECT id FROM unattributed_events ORDER BY id DESC LIMIT ${UNATTRIBUTED_KEEP})`);
    });
  }

  async listUnattributed(limit: number) {
    const rows = await this.backend.query<{ event_id: string; account_id: string | null; event: string; received_at: string; reason: string; body: string }>(
      'SELECT event_id, account_id, event, received_at, reason, body FROM unattributed_events ORDER BY id DESC LIMIT ?',
      [limit],
    );
    return rows.map((r) => ({ eventId: r.event_id, accountId: r.account_id, event: r.event, receivedAt: r.received_at, reason: r.reason, body: r.body }));
  }

  async pruneEvents(before: Date) {
    await this.backend.run('DELETE FROM seen_events WHERE seen_at < ?', [before.toISOString()]);
  }

  close() {
    return this.backend.close();
  }
}
