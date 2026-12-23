import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

/** Minimal D1 stand-in backed by Node's built-in SQLite, for tests only. */
class FakeStatement {
  constructor(
    private readonly db: DatabaseSync,
    readonly sql: string,
    private readonly params: SQLInputValue[] = [],
  ) {}

  bind(...params: SQLInputValue[]): FakeStatement {
    return new FakeStatement(this.db, this.sql, params);
  }

  async first<T>(): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.params);
    return row === undefined ? null : ({ ...row } as T);
  }

  async all<T>(): Promise<{ results: T[] }> {
    return { results: this.db.prepare(this.sql).all(...this.params).map((row) => ({ ...row }) as T) };
  }

  async run(): Promise<{ meta: { changes: number } }> {
    return { meta: { changes: Number(this.runSync().changes) } };
  }

  runSync(): { changes: number | bigint } {
    return this.db.prepare(this.sql).run(...this.params);
  }
}

export class FakeD1 {
  readonly db = new DatabaseSync(':memory:');

  constructor() {
    const migration = readFileSync(new URL('../../migrations/0001_init.sql', import.meta.url), 'utf8');
    this.db.exec(migration);
  }

  prepare(sql: string): FakeStatement {
    return new FakeStatement(this.db, sql);
  }

  async batch(statements: FakeStatement[]): Promise<void> {
    this.db.exec('BEGIN');
    try {
      for (const statement of statements) {
        statement.runSync();
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  asD1(): D1Database {
    return this as unknown as D1Database;
  }
}
