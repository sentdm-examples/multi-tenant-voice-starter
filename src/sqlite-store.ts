import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { ADDED_COLUMNS, type Backend, type Db, type Tx, EVENT_RETENTION_MS, SqlStore, schemaStatements } from './sql-store';

class SqliteBackend implements Backend {
  private readonly db: DatabaseSync;
  // One connection serves every call. A transaction spans awaits, so other calls wait until it ends.
  private tail: Promise<unknown> = Promise.resolve();

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    for (const statement of schemaStatements('sqlite')) this.db.exec(statement);
    // A file made by an earlier version lacks the columns added since. CREATE TABLE IF NOT EXISTS leaves its tables as they are.
    for (const { table, column, type } of ADDED_COLUMNS) {
      const present = (this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((existing) => existing.name === column);
      if (!present) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  }

  private exclusive<T>(work: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(work);
    this.tail = result.catch(() => undefined);
    return result;
  }

  private direct(): Db {
    return {
      query: async <T>(sql: string, params: unknown[] = []) => this.db.prepare(sql).all(...(params as SQLInputValue[])) as T[],
      run: async (sql, params = []) => Number(this.db.prepare(sql).run(...(params as SQLInputValue[])).changes),
    };
  }

  query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.exclusive(() => this.direct().query<T>(sql, params));
  }

  run(sql: string, params: unknown[] = []): Promise<number> {
    return this.exclusive(() => this.direct().run(sql, params));
  }

  transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const result = await work({ ...this.direct(), lock: async () => undefined });
        this.db.exec('COMMIT');
        return result;
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    });
  }

  async close(): Promise<void> {
    await this.exclusive(() => this.db.close());
  }
}

export class SqliteStore extends SqlStore {
  constructor(path: string) {
    super(new SqliteBackend(path));
    void this.pruneEvents(new Date(Date.now() - EVENT_RETENTION_MS));
  }
}
