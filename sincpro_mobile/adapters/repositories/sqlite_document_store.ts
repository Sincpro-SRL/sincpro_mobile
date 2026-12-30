import {
  type CompiledCriteria,
  countStatement,
  selectStatement,
} from "@sincpro/mobile/domain/database/criteria_sql";
import {
  type ColumnDefinition,
  missingColumns,
} from "@sincpro/mobile/domain/database/migration_plan";
import { type SqlStatement } from "@sincpro/mobile/domain/database/sql";
import {
  type ColumnValue,
  type DocumentRow,
  type DocumentStore,
} from "@sincpro/mobile/domain/repositories/document_store";
import { DBCursor } from "@sincpro/mobile/infrastructure/database";
import {
  addColumnStatement,
  tableColumns,
  tableColumnsSync,
} from "@sincpro/mobile/infrastructure/database/schema";

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

export class SqliteDocumentStore implements DocumentStore {
  private readonly integerColumns: ReadonlySet<string>;
  private ready: Promise<void> | null = null;
  private syncReady = false;

  constructor(
    readonly table: string,
    private readonly columnNames: readonly string[] = [],
    integerColumns: readonly string[] = [],
    private readonly cursor = DBCursor,
  ) {
    assertIdentifier(table);
    for (const name of columnNames) assertIdentifier(name);
    this.integerColumns = new Set(integerColumns);
  }

  within(cursor: typeof DBCursor) {
    return new SqliteDocumentStore(
      this.table,
      this.columnNames,
      [...this.integerColumns],
      cursor,
    );
  }

  async read(uuid: string): Promise<DocumentRow | null> {
    await this.ensure();
    const row = await this.cursor.getFirstAsync<Record<string, ColumnValue>>(
      `SELECT ${this.selected()} FROM ${this.table} WHERE uuid = ?`,
      uuid,
    );
    return row ? toDocument(row, this.columnNames) : null;
  }

  readSync(uuid: string): DocumentRow | null {
    this.ensureSync();
    const row = this.cursor.getFirstSync<Record<string, ColumnValue>>(
      `SELECT ${this.selected()} FROM ${this.table} WHERE uuid = ?`,
      uuid,
    );
    return row ? toDocument(row, this.columnNames) : null;
  }

  async insert(row: DocumentRow): Promise<void> {
    await this.ensure();
    const names = this.names();
    await this.cursor.mutateDatabase(
      `INSERT INTO ${this.table} (${names.join(", ")}) VALUES (${placeholders(names.length)})`,
      ...this.values(row),
    );
  }

  async update(row: DocumentRow, expectedVersion: number): Promise<boolean> {
    await this.ensure();
    const assignments = ["version", "data", ...this.columnNames]
      .map((name) => `${name} = ?`)
      .join(", ");
    const result = await this.cursor.mutateDatabase(
      `UPDATE ${this.table} SET ${assignments} WHERE uuid = ? AND version = ?`,
      row.version,
      row.data,
      ...this.columnNames.map((name) => row.columns[name] ?? null),
      row.uuid,
      expectedVersion,
    );
    return result.changes === 1;
  }

  async upsert(row: DocumentRow): Promise<void> {
    await this.ensure();
    const names = this.names();
    const assignments = ["version", "data", ...this.columnNames]
      .map((name) => `${name} = excluded.${name}`)
      .join(", ");
    await this.cursor.mutateDatabase(
      `INSERT INTO ${this.table} (${names.join(", ")}) VALUES (${placeholders(names.length)}) ON CONFLICT(uuid) DO UPDATE SET ${assignments}`,
      ...this.values(row),
    );
  }

  async remove(uuid: string): Promise<void> {
    await this.ensure();
    await this.cursor.mutateDatabase(`DELETE FROM ${this.table} WHERE uuid = ?`, uuid);
  }

  async list(): Promise<DocumentRow[]> {
    await this.ensure();
    const rows = await this.cursor.getAllAsync<Record<string, ColumnValue>>(
      `SELECT ${this.selected()} FROM ${this.table}`,
    );
    return rows.map((row) => toDocument(row, this.columnNames));
  }

  async selectMatching(
    compiled: CompiledCriteria,
    from?: SqlStatement,
  ): Promise<DocumentRow[]> {
    await this.ensure();
    const select = selectStatement(compiled, from ?? this.table, this.selected());
    const rows = await this.cursor.getAllAsync<Record<string, ColumnValue>>(
      select.text,
      ...select.params,
    );
    return rows.map((row) => toDocument(row, this.columnNames));
  }

  async countMatching(
    compiled: CompiledCriteria,
    ceiling?: number,
    from?: SqlStatement,
  ): Promise<number> {
    await this.ensure();
    const counting = countStatement(compiled, from ?? this.table, ceiling);
    const row = await this.cursor.getFirstAsync<{ total: number }>(
      counting.text,
      ...counting.params,
    );
    return Number(row?.total ?? 0);
  }

  hasColumn(name: string): boolean {
    return this.columnNames.includes(name);
  }

  selectBySync(column: string, value: ColumnValue): DocumentRow[] {
    this.assertColumn(column);
    this.ensureSync();
    const rows = this.cursor.getAllSync<Record<string, ColumnValue>>(
      `SELECT ${this.selected()} FROM ${this.table} WHERE ${column} = ?`,
      value,
    );
    return rows.map((row) => toDocument(row, this.columnNames));
  }

  inTransaction(): boolean {
    return this.cursor.inTransaction();
  }

  transaction<T>(work: () => Promise<T>): Promise<T> {
    return this.cursor.transaction(work);
  }

  private names(): string[] {
    return ["uuid", "version", "data", ...this.columnNames];
  }

  private selected(): string {
    return this.names().join(", ");
  }

  private values(row: DocumentRow): ColumnValue[] {
    return [
      row.uuid,
      row.version,
      row.data,
      ...this.columnNames.map((name) => row.columns[name] ?? null),
    ];
  }

  private definition(): string {
    const extras = this.columnNames
      .map((name) => `${name} ${this.columnDefinition(name)}`)
      .join(", ");
    const tail = extras ? `, ${extras}` : "";
    return `CREATE TABLE IF NOT EXISTS ${this.table} (uuid TEXT PRIMARY KEY NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL${tail})`;
  }

  private columnDefinition(name: string): string {
    if (name === "ackedVersion") return "INTEGER NOT NULL DEFAULT 0";
    return this.integerColumns.has(name) ? "INTEGER" : "TEXT";
  }

  private ensure(): Promise<void> {
    if (!this.ready) {
      this.ready = this.create().catch((error) => {
        this.ready = null;
        throw error;
      });
    }
    return this.ready;
  }

  private wanted(): ColumnDefinition[] {
    return [
      { name: "version", definition: "INTEGER NOT NULL DEFAULT 1" },
      { name: "data", definition: "TEXT NOT NULL DEFAULT '{}'" },
      ...this.columnNames.map((name) => ({
        name,
        definition: this.columnDefinition(name),
      })),
    ];
  }

  private async create(): Promise<void> {
    const existing = await tableColumns(this.table, this.cursor);
    if (existing.length === 0) {
      await this.cursor.execAsync(this.definition());
    } else {
      for (const column of missingColumns(existing, this.wanted())) {
        await this.cursor.execAsync(
          addColumnStatement(this.table, column.name, column.definition),
        );
      }
    }
    for (const name of this.columnNames) {
      await this.cursor.execAsync(
        `CREATE INDEX IF NOT EXISTS idx_${this.table}_${name} ON ${this.table} (${name})`,
      );
    }
  }

  private ensureSync(): void {
    if (this.syncReady) return;
    const existing = tableColumnsSync(this.table, this.cursor);
    if (existing.length === 0) {
      this.cursor.mutateDatabaseSync(this.definition());
    } else {
      for (const column of missingColumns(existing, this.wanted())) {
        this.cursor.mutateDatabaseSync(
          addColumnStatement(this.table, column.name, column.definition),
        );
      }
    }
    for (const name of this.columnNames) {
      this.cursor.mutateDatabaseSync(
        `CREATE INDEX IF NOT EXISTS idx_${this.table}_${name} ON ${this.table} (${name})`,
      );
    }
    this.syncReady = true;
  }

  private assertColumn(name: string): void {
    if (!this.hasColumn(name)) throw new Error(`unknown column: ${name}`);
  }
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function toDocument(
  row: Record<string, ColumnValue>,
  columnNames: readonly string[],
): DocumentRow {
  const columns: Record<string, ColumnValue> = {};
  for (const name of columnNames) columns[name] = row[name] ?? null;
  return {
    uuid: String(row.uuid),
    version: Number(row.version),
    data: String(row.data),
    columns,
  };
}

function assertIdentifier(name: string): void {
  if (!IDENTIFIER.test(name)) {
    throw new Error(`invalid SQL identifier: ${name}`);
  }
}
