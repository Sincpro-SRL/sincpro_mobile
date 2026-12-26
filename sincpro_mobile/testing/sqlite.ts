import { AsyncLocalStorage } from "node:async_hooks";
import { DatabaseSync } from "node:sqlite";

import {
  type DocumentRepository,
  documents,
  type DocumentSpec,
  RepositoryScope,
} from "../adapters/repositories/documents";
import type { CompiledCriteria } from "../domain/database/criteria_sql";
import type { SqlStatement } from "../domain/database/sql";
import { countStatement, selectStatement } from "../domain/database/statements";
import type { Entity } from "../domain/entity/entity";
import type { AnyClass } from "../domain/entity/relations";
import type {
  ColumnValue,
  DocumentRow,
  DocumentStore,
} from "../domain/repositories/document_store";

function identifier(name: string) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name))
    throw new Error("Invalid SQLite identifier: " + name);
  return name;
}

export class MemoryDocumentDatabase {
  private readonly scope = new RepositoryScope();
  repository<T extends Entity, R extends DocumentRepository<T> = DocumentRepository<T>>(
    type: AnyClass<T>,
    table: string,
    spec: DocumentSpec<T, R> = {},
  ): R {
    return documents(type, spec, (names) => this.store(table, names), this.scope);
  }
  private tablesByName = new Map<string, Map<string, DocumentRow>>();
  private readonly active = new AsyncLocalStorage<{ open: boolean }>();
  private readonly columns = new Map<string, readonly string[]>();
  store(table: string, columns?: readonly string[]) {
    return new MemoryDocumentStore(this, table, columns ?? this.columns.get(table) ?? []);
  }
  register(table: string, columns: readonly string[]) {
    identifier(table);
    columns.forEach(identifier);
    this.columns.set(table, columns);
    this.table(table);
  }
  columnsFor(table: string) {
    return this.columns.get(table) ?? [];
  }
  private tail: Promise<void> = Promise.resolve();

  /** Every table and its rows: what a statement reads, put in SQLite for it. */
  tables(): [string, Map<string, DocumentRow>][] {
    return [...this.tablesByName];
  }

  table(name: string): Map<string, DocumentRow> {
    let rows = this.tablesByName.get(name);
    if (!rows) {
      rows = new Map();
      this.tablesByName.set(name, rows);
    }
    return rows;
  }

  inTransaction(): boolean {
    return this.active.getStore()?.open === true;
  }

  async transaction<T>(work: () => Promise<T>): Promise<T> {
    if (this.inTransaction()) return this.withRollback(work);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = this.tail;
    this.tail = gate;
    await previous;
    const owner = { open: true };
    try {
      return await this.active.run(owner, () => this.withRollback(work));
    } finally {
      owner.open = false;
      release();
    }
  }
  private async withRollback<T>(work: () => Promise<T>): Promise<T> {
    const backup = cloneTables(this.tablesByName);
    try {
      return await work();
    } catch (error) {
      this.tablesByName = backup;
      throw error;
    }
  }
}

function cloneTables(
  tables: Map<string, Map<string, DocumentRow>>,
): Map<string, Map<string, DocumentRow>> {
  const copy = new Map<string, Map<string, DocumentRow>>();
  for (const [name, rows] of tables) {
    copy.set(name, new Map(rows));
  }
  return copy;
}

function copyRow(row: DocumentRow): DocumentRow {
  return {
    uuid: row.uuid,
    version: row.version,
    data: row.data,
    columns: { ...row.columns },
  };
}

export class MemoryDocumentStore implements DocumentStore {
  constructor(
    private readonly database: MemoryDocumentDatabase,
    readonly table: string,
    private readonly columnNames: readonly string[] = [],
  ) {
    database.register(table, columnNames);
  }

  async read(uuid: string): Promise<DocumentRow | null> {
    return this.readSync(uuid);
  }

  readSync(uuid: string): DocumentRow | null {
    const row = this.database.table(this.table).get(uuid);
    return row ? copyRow(row) : null;
  }

  async insert(row: DocumentRow): Promise<void> {
    const rows = this.database.table(this.table);
    if (rows.has(row.uuid)) {
      throw new Error(`UNIQUE constraint failed: ${this.table}.uuid`);
    }
    rows.set(row.uuid, copyRow(row));
  }

  async update(row: DocumentRow, expectedVersion: number): Promise<boolean> {
    const rows = this.database.table(this.table);
    const current = rows.get(row.uuid);
    if (!current || current.version !== expectedVersion) return false;
    rows.set(row.uuid, copyRow(row));
    return true;
  }

  async upsert(row: DocumentRow): Promise<void> {
    this.database.table(this.table).set(row.uuid, copyRow(row));
  }

  async remove(uuid: string): Promise<void> {
    this.database.table(this.table).delete(uuid);
  }

  async list(): Promise<DocumentRow[]> {
    return [...this.database.table(this.table).values()].map(copyRow);
  }

  /**
   * The rows the compiled statement reads, read by SQLite itself: the tables in memory are put in
   * an in-memory database and the very statement the real store runs is run there, so a test
   * reads what the phone would.
   */
  async selectMatching(
    compiled: CompiledCriteria,
    from?: SqlStatement,
  ): Promise<DocumentRow[]> {
    const select = selectStatement(compiled, from ?? this.table, "*");
    return this.run(select).map((row) => ({
      uuid: String(row.uuid),
      version: Number(row.version),
      data: String(row.data),
      columns: Object.fromEntries(
        this.columnNames.map((name) => [name, (row[name] ?? null) as ColumnValue]),
      ),
    }));
  }

  async countMatching(
    compiled: CompiledCriteria,
    ceiling?: number,
    from?: SqlStatement,
  ): Promise<number> {
    const [row] = this.run(countStatement(compiled, from ?? this.table, ceiling));
    return Number(row?.total ?? 0);
  }

  private run(statement: SqlStatement): Record<string, unknown>[] {
    const sqlite = new DatabaseSync(":memory:");
    try {
      this.database.table(this.table);
      for (const [name, rows] of this.database.tables()) {
        const extra = [
          ...new Set([
            ...this.database.columnsFor(name),
            ...[...rows.values()].flatMap((row) => Object.keys(row.columns)),
          ]),
        ];
        const columns = ["uuid", "version", "data", ...extra.map(identifier)];
        sqlite.exec(`CREATE TABLE ${name} (${columns.join(", ")})`);
        const insert = sqlite.prepare(
          `INSERT INTO ${name} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
        );
        for (const row of rows.values()) {
          insert.run(
            row.uuid,
            row.version,
            row.data,
            ...extra.map((one) => row.columns[one] ?? null),
          );
        }
      }
      return sqlite.prepare(statement.text).all(...statement.params) as Record<
        string,
        unknown
      >[];
    } finally {
      sqlite.close();
    }
  }

  hasColumn(name: string): boolean {
    return this.columnNames.includes(name);
  }

  selectBySync(column: string, value: ColumnValue): DocumentRow[] {
    if (!this.hasColumn(column)) throw new Error(`unknown column: ${column}`);
    return [...this.database.table(this.table).values()]
      .filter((row) => row.columns[column] === value)
      .map(copyRow);
  }

  inTransaction(): boolean {
    return this.database.inTransaction();
  }

  transaction<T>(work: () => Promise<T>): Promise<T> {
    return this.database.transaction(work);
  }
}
