// A D1 stand-in over bun:sqlite: prepare/bind/first/all/run/batch, with the real
// migration applied and foreign keys on, as D1 has them.

import { Database, type SQLQueryBindings } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { D1Database, D1PreparedStatement, D1Result } from "../src/types.ts";

const MIGRATION = join(import.meta.dir, "..", "migrations", "0001_init.sql");

class Statement implements D1PreparedStatement {
  constructor(private db: Database, readonly sql: string, private params: SQLQueryBindings[] = []) {}

  bind(...values: unknown[]): D1PreparedStatement {
    for (const v of values) {
      // D1 refuses undefined and objects; so does the fake, so a bug cannot hide here.
      if (v === undefined || (typeof v === "object" && v !== null)) throw new Error(`D1_TYPE_ERROR: unsupported bind value`);
    }
    return new Statement(this.db, this.sql, values as SQLQueryBindings[]);
  }

  async first<T>(): Promise<T | null> {
    return (this.db.query(this.sql).get(...this.params) as T | null) ?? null;
  }

  async all<T>(): Promise<D1Result<T>> {
    return { results: this.db.query(this.sql).all(...this.params) as T[], success: true, meta: {} };
  }

  runSync(): D1Result {
    const r = this.db.query(this.sql).run(...this.params);
    return { results: [], success: true, meta: { changes: r.changes } };
  }

  async run(): Promise<D1Result> {
    return this.runSync();
  }
}

export interface FakeD1 extends D1Database {
  sqlite: Database;
  /** Every row of every table, stringified: for "this value is nowhere in the DB" checks. */
  dump(): string;
  count(table: string): number;
}

export function fakeD1(): FakeD1 {
  const sqlite = new Database(":memory:", { strict: true });
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(readFileSync(MIGRATION, "utf8"));
  const tables = (sqlite.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
  return {
    sqlite,
    prepare: (sql) => new Statement(sqlite, sql),
    async batch(statements) {
      return sqlite.transaction(() => statements.map((s) => (s as Statement).runSync()))();
    },
    dump: () => JSON.stringify(tables.map((t) => [t, sqlite.query(`SELECT * FROM "${t}"`).all()])),
    count: (table) => (sqlite.query(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n,
  };
}
