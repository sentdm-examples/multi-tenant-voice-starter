import pg from 'pg';
import { type Backend, type Db, type Tx, EVENT_RETENTION_MS, SqlStore, schemaStatements } from './sql-store';

// Any constant works: it only has to be the same in every process that creates the schema.
const SCHEMA_LOCK = 7_204_113;

interface SchemaClient {
  query(sql: string, params?: unknown[]): Promise<unknown>;
  release(): void;
}

// The schema is created under an advisory lock so that two instances starting together do not race. The lock is transaction scoped
// and the statements run in that same transaction. A session scoped lock would leak behind a connection pooler such as the
// PgBouncer of a Neon or Supabase pooled address, which can send the unlock to another server connection than the lock. The leaked
// lock then blocks every later start, and on Vercel every request, because the app opens the store before it answers any.
export async function createPostgresSchema(pool: { connect(): Promise<SchemaClient> }): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [SCHEMA_LOCK]);
    for (const statement of schemaStatements('postgres')) await client.query(statement);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

const numbered = (sql: string) => {
  let n = 0;
  return sql.replace(/\?/g, () => `$${++n}`);
};

const over = (target: pg.Pool | pg.PoolClient): Db => ({
  query: async <T>(sql: string, params: unknown[] = []) => (await target.query(numbered(sql), params)).rows as T[],
  run: async (sql, params = []) => (await target.query(numbered(sql), params)).rowCount ?? 0,
});

class PostgresBackend implements Backend {
  private readonly pooled: Db;

  constructor(readonly pool: pg.Pool) {
    this.pooled = over(pool);
  }

  query<T>(sql: string, params?: unknown[]) {
    return this.pooled.query<T>(sql, params);
  }

  run(sql: string, params?: unknown[]) {
    return this.pooled.run(sql, params);
  }

  async transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work({ ...over(client), lock: async (key) => void (await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key])) });
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  createSchema() {
    return createPostgresSchema(this.pool);
  }

  close() {
    return this.pool.end();
  }
}

export class PostgresStore extends SqlStore {
  static async connect(url: string, poolMax = 5): Promise<PostgresStore> {
    // TLS is configured through the connection string (for example ?sslmode=require), and the server certificate is verified.
    const pool = new pg.Pool({
      connectionString: url,
      max: poolMax,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
    });
    pool.on('error', () => undefined);
    const backend = new PostgresBackend(pool);
    try {
      await backend.createSchema();
    } catch (err) {
      await pool.end().catch(() => undefined);
      throw err;
    }
    const store = new PostgresStore(backend);
    await store.pruneEvents(new Date(Date.now() - EVENT_RETENTION_MS));
    return store;
  }
}
