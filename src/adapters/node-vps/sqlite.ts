import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import type { StorageAdapter, StorageStatement } from "../../core/adapters";

function sqliteValue(value: unknown): SQLInputValue {
  if (typeof value === "boolean") return Number(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value === null || typeof value === "string" || typeof value === "number" ||
      typeof value === "bigint") return value;
  throw new TypeError("Unsupported SQL bind value");
}

class SqliteStatement implements StorageStatement {
  constructor(
    readonly database: DatabaseSync,
    private readonly statement: StatementSync,
    private readonly values: SQLInputValue[] = [],
  ) {}

  bind(...values: unknown[]): StorageStatement {
    return new SqliteStatement(this.database, this.statement, values.map(sqliteValue));
  }

  async all<T>(): Promise<{ results: T[] }> {
    return { results: this.statement.all(...this.values) as T[] };
  }

  async first<T>(): Promise<T | null> {
    return (this.statement.get(...this.values) as T | undefined) ?? null;
  }

  async run() {
    return this.execute();
  }

  execute() {
    const { changes } = this.statement.run(...this.values);
    return { meta: { changes: Number(changes) } };
  }
}

export class SqliteStorageAdapter implements StorageAdapter {
  private readonly database: DatabaseSync;
  private expectedMigration?: number;

  constructor(filename: string) {
    this.database = new DatabaseSync(filename);
    try {
      this.database.exec("PRAGMA busy_timeout = 1000; PRAGMA foreign_keys = ON;");
      const journal = this.database.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode;
      if (journal !== "wal") throw new Error("SQLite WAL mode unavailable");
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  prepare(query: string): StorageStatement {
    return new SqliteStatement(this.database, this.database.prepare(query));
  }

  async batch(statements: StorageStatement[]) {
    return this.transaction(() => statements.map((statement) => {
      if (!(statement instanceof SqliteStatement) || statement.database !== this.database) {
        throw new TypeError("SQL statement belongs to another storage adapter");
      }
      return statement.execute();
    }));
  }

  migrate(directory: string): void {
    const files = readdirSync(directory).filter((name) => /^[0-9]{4}_.+\.sql$/.test(name)).sort();
    if (files.length === 0) throw new Error("No SQLite migrations found");

    let previousVersion = 0;
    const migrations = files.map((name) => {
      const version = Number(name.slice(0, 4));
      if (version <= previousVersion) throw new Error("SQLite migration versions must increase");
      previousVersion = version;
      const contents = readFileSync(join(directory, name), "utf8");
      const checksum = createHash("sha256").update(contents).digest("hex");
      return { version, name, contents, checksum };
    });

    this.transaction(() => {
      this.database.exec(`CREATE TABLE IF NOT EXISTS status_schema_migrations (
        version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL
      )`);
      const applied = this.database.prepare("SELECT version, name, checksum FROM status_schema_migrations ORDER BY version").all();
      applied.forEach((row, index) => {
        const file = migrations[index];
        if (!file || row.version !== file.version || row.name !== file.name || row.checksum !== file.checksum) {
          throw new Error("Applied SQLite migrations differ from packaged history");
        }
      });
      const record = this.database.prepare("INSERT INTO status_schema_migrations (version, name, checksum) VALUES (?, ?, ?)");
      for (const migration of migrations.slice(applied.length)) {
        this.database.exec(migration.contents);
        record.run(migration.version, migration.name, migration.checksum);
      }
    });

    this.expectedMigration = previousVersion;
  }

  isHealthy(): boolean {
    if (this.expectedMigration === undefined) return false;
    try {
      if (this.database.prepare("PRAGMA journal_mode").get()?.journal_mode !== "wal") return false;
      this.database.exec("BEGIN IMMEDIATE");
      try {
        const row = this.database.prepare("SELECT MAX(version) AS version FROM status_schema_migrations").get();
        const result = this.database.prepare("UPDATE status_schema_migrations SET name = name WHERE version = ?").run(this.expectedMigration);
        return row?.version === this.expectedMigration && Number(result.changes) === 1;
      } finally {
        this.database.exec("ROLLBACK");
      }
    } catch {
      return false;
    }
  }

  close(): void {
    this.database.close();
  }

  private transaction<T>(work: () => T): T {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}
