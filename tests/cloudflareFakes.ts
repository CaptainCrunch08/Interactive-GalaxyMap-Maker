import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Env } from "../functions/types";
import { CURRENT_TERMS_VERSION } from "../functions/_shared/terms";

const MIGRATIONS_DIR = join(import.meta.dirname, "..", "migrations");

type Fault = "batch-before-commit" | "batch-after-commit" | "first";

/** Minimal D1 stand-in over node:sqlite, with injectable failures. */
export class FakeD1 {
  readonly sqlite = new DatabaseSync(":memory:");
  private faults: Fault[] = [];

  constructor(migrations: "all" | string[] = "all") {
    this.sqlite.exec("PRAGMA foreign_keys = ON");
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
    for (const file of migrations === "all" ? files : migrations) {
      this.migrate(file);
    }
  }

  migrate(file: string): void {
    this.sqlite.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
  }

  failNext(fault: Fault): void {
    this.faults.push(fault);
  }

  private takeFault(fault: Fault): boolean {
    const i = this.faults.indexOf(fault);
    if (i === -1) return false;
    this.faults.splice(i, 1);
    return true;
  }

  prepare(sql: string): FakeStatement {
    return new FakeStatement(this, sql, []);
  }

  async batch(statements: FakeStatement[]) {
    if (this.takeFault("batch-before-commit")) {
      throw new Error("D1_ERROR: network connection lost");
    }
    this.sqlite.exec("BEGIN");
    try {
      const results = statements.map((s) => s.execute());
      this.sqlite.exec("COMMIT");
      if (this.takeFault("batch-after-commit")) {
        throw new Error("D1_ERROR: network connection lost");
      }
      return results;
    } catch (err) {
      if (this.sqlite.isTransaction) this.sqlite.exec("ROLLBACK");
      throw err;
    }
  }

  checkFirstFault(): void {
    if (this.takeFault("first")) throw new Error("D1_ERROR: network connection lost");
  }

  rows<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.sqlite.prepare(sql).all(...params) as T[];
  }
}

class FakeStatement {
  constructor(
    private db: FakeD1,
    private sql: string,
    private params: SQLInputValue[],
  ) {}

  bind(...params: SQLInputValue[]): FakeStatement {
    return new FakeStatement(this.db, this.sql, params);
  }

  execute() {
    const stmt = this.db.sqlite.prepare(this.sql);
    if (/^\s*SELECT/i.test(this.sql)) {
      const results = stmt.all(...this.params);
      return { success: true, results, meta: { changes: 0 } };
    }
    const info = stmt.run(...this.params);
    return { success: true, results: [], meta: { changes: Number(info.changes) } };
  }

  async run() {
    return this.execute();
  }

  async all() {
    return this.execute();
  }

  async first<T>(): Promise<T | null> {
    this.db.checkFirstFault();
    return (this.db.sqlite.prepare(this.sql).get(...this.params) as T) ?? null;
  }
}

/** In-memory R2 stand-in. `beforeGet` lets a test interleave work with a read. */
export class FakeR2 {
  readonly objects = new Map<string, string>();
  beforeGet: ((key: string) => Promise<void>) | null = null;

  async put(key: string, body: string) {
    this.objects.set(key, body);
  }

  async get(key: string) {
    const hook = this.beforeGet;
    this.beforeGet = null;
    if (hook) await hook(key);
    const body = this.objects.get(key);
    return body === undefined ? null : { text: async () => body };
  }

  async delete(keys: string | string[]) {
    for (const k of Array.isArray(keys) ? keys : [keys]) this.objects.delete(k);
  }
}

export function fakeEnv(db = new FakeD1(), r2 = new FakeR2(), vars: Partial<Env> = {}) {
  return { db, r2, env: { DB: db, MAPS: r2, ...vars } as unknown as Env };
}

/** Insert an active account directly, as if it had signed in before. */
export function addUser(db: FakeD1, id: string, email = `${id}@example.test`): string {
  db.sqlite
    .prepare(
      `INSERT INTO users (id, google_sub, email, created_at, last_login_at, terms_version, terms_accepted_at,
                          eligibility_policy, eligibility_confirmed_at)
       VALUES (?, ?, ?, '2026-12-01T00:00:00.000Z', ?, ?, '2026-12-01T00:00:00.000Z',
               '18:US', '2026-12-01T00:00:00.000Z')`,
    )
    .run(id, `sub-${id}`, email, new Date().toISOString(), CURRENT_TERMS_VERSION);
  return id;
}
