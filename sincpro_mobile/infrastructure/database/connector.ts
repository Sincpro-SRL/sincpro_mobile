import { logger, loggerAdapter } from "@sincpro/client-framework";
import type { SqlStatement } from "@sincpro/mobile/domain/database/sql";
import { DomainAppError } from "@sincpro/mobile/exceptions";
import { errorAttributes } from "@sincpro/mobile/infrastructure/logger";
import { Mutex } from "async-mutex";
import {
  openDatabaseSync,
  SQLiteDatabase,
  SQLiteRunResult,
  SQLiteVariadicBindParams,
} from "expo-sqlite";

/*
 * Every call reaches SQLite through the synchronous native functions, even behind the async API.
 * On iOS, expo-modules-jsi 58 encodes the result of an async expo-sqlite call from a Swift
 * cooperative thread instead of the JavaScript thread: Hermes is touched off its thread, its heap
 * gets corrupted and the app crashes a moment later (seen on logout, when many tables are cleared
 * at once). The sync functions run and encode on the JavaScript thread. The mutex keeps the order
 * of operations. Go back to the async functions once expo/expo#52754 and #51040 are fixed.
 */

export const DB_NAME = "distribution.db";
let dbInstance: SQLiteDatabase | null = null;
let currentTx: SQLiteDatabase | null = null;
const dbLock = new Mutex();

// Telemetry/queue tables are excluded from query logging: logging their
// mutations would feed the log pipeline its own writes — and a failing
// telemetry insert logs at ERROR (always remote), which tries to insert again,
// amplifying under exactly the offline/full conditions where inserts fail.
const SKIP_LOG_TABLES = ["stored_events", "telemetry_queue", "spans_queue"];

function shouldLogQuery(query: string): boolean {
  const lowerQuery = query.toLowerCase();
  return !SKIP_LOG_TABLES.some((table) => lowerQuery.includes(table));
}

export async function getDatabase(): Promise<SQLiteDatabase> {
  return getDatabaseSync();
}

function initDatabaseSync(): SQLiteDatabase {
  logger.info("Initializing database connection (sync)...");
  const db = openDatabaseSync(DB_NAME);
  db.execSync("PRAGMA journal_mode = WAL;");
  db.execSync("PRAGMA foreign_keys = ON;");
  return db;
}

export function getDatabaseSync(): SQLiteDatabase {
  if (!dbInstance) {
    dbInstance = initDatabaseSync();
  }
  return dbInstance;
}

async function withDB<T>(fn: (db: SQLiteDatabase) => Promise<T>): Promise<T> {
  if (currentTx) return fn(currentTx);
  return dbLock.runExclusive(async () => fn(await getDatabase()));
}

function withDBSync<T>(fn: (db: SQLiteDatabase) => T): T {
  if (isolated)
    throw new DomainAppError("Use the active SQLite transaction for synchronous access");
  return fn(getDatabaseSync());
}

let isolated = false;

export interface SqliteTransaction {
  run(statement: SqlStatement): SQLiteRunResult;
  first<Row>(statement: SqlStatement): Row | null;
  all<Row>(statement: SqlStatement): Row[];
}

/** Only the supplied handle can access this connection until the callback settles.
 * Pass it to every participating adapter. Awaiting the global cursor inside would
 * wait on the transaction itself. SQL and transaction control belong to separate layers.
 */
export function sqliteTransaction<T>(
  work: (transaction: SqliteTransaction) => T | Promise<T>,
): Promise<T> {
  return onConnection((transaction) => work(transaction));
}

/** Internal cursor for adapters which also prepare tables in this transaction. */
export function onConnection<T>(
  work: (transaction: SqliteTransaction, cursor: typeof DBCursor) => T | Promise<T>,
  beforeCommit?: () => void,
): Promise<T> {
  return dbLock.runExclusive(async () => {
    const db = getDatabaseSync();
    let active = true;
    function check({ text }: SqlStatement) {
      if (!active) throw new DomainAppError("Expired SQLite transaction");
      if (!/^\s*(?:SELECT|INSERT|UPDATE|DELETE|REPLACE|WITH)\b/i.test(text)) {
        throw new DomainAppError("Expected one SQLite query or mutation");
      }
    }
    const transaction: SqliteTransaction = {
      run(statement) {
        check(statement);
        return db.runSync(statement.text, ...statement.params);
      },
      first<Row>(statement: SqlStatement) {
        check(statement);
        return db.getFirstSync<Row>(statement.text, ...statement.params);
      },
      all<Row>(statement: SqlStatement) {
        check(statement);
        return db.getAllSync<Row>(statement.text, ...statement.params);
      },
    };
    db.execSync("BEGIN IMMEDIATE;");
    isolated = true;
    try {
      const connection = () => {
        if (!active) throw new DomainAppError("Expired SQLite transaction");
        return db;
      };
      let failed = false;
      let writing = false;
      const cursor = {
        ...queries(
          (fn) => fn(connection()),
          (fn) => fn(connection()),
        ),
        inTransaction: () => true,
        async transaction<R>(nested: () => Promise<R>) {
          connection();
          if (writing) {
            failed = true;
            throw new DomainAppError("Await each repository write in the unit of work");
          }
          writing = true;
          try {
            return await nested();
          } catch (error) {
            failed = true;
            throw error;
          } finally {
            writing = false;
          }
        },
      };
      const result = await work(transaction, cursor);
      if (failed || writing)
        throw new DomainAppError("Incomplete repository write in SQLite transaction");
      beforeCommit?.();
      db.execSync("COMMIT;");
      return result;
    } catch (error) {
      db.execSync("ROLLBACK;");
      throw error;
    } finally {
      active = false;
      isolated = false;
    }
  });
}

export const DBCursor = {
  inTransaction(): boolean {
    return currentTx !== null;
  },

  async transaction<T>(work: () => Promise<T>): Promise<T> {
    return dbLock.runExclusive(async () => {
      const db = await getDatabase();
      db.execSync("BEGIN;");
      currentTx = db;
      try {
        const result = await work();
        db.execSync("COMMIT;");
        return result;
      } catch (error) {
        db.execSync("ROLLBACK;");
        throw error;
      } finally {
        currentTx = null;
      }
    });
  },

  ...queries(withDB, withDBSync),
};

function queries(
  withDB: <T>(fn: (db: SQLiteDatabase) => Promise<T>) => Promise<T>,
  withDBSync: <T>(fn: (db: SQLiteDatabase) => T) => T,
) {
  return {
    async mutateDatabase(
      query: string,
      ...params: SQLiteVariadicBindParams
    ): Promise<SQLiteRunResult> {
      const safeQuery = `${query.trim()};`;
      return withDB(async (db) => {
        try {
          if (shouldLogQuery(safeQuery)) {
            loggerAdapter.info(`Database mutation: ${safeQuery}]`);
          }
          const result = db.runSync(safeQuery, ...params);
          if (shouldLogQuery(safeQuery)) {
            loggerAdapter.debug("Database mutation result", {
              row_id: result.lastInsertRowId,
            });
          }
          return result;
        } catch (error) {
          loggerAdapter.error("Database mutation failed", {
            ...errorAttributes(error),
            sql: safeQuery,
          });
          throw error;
        }
      });
    },

    async getFirstAsync<T>(
      query: string,
      ...params: SQLiteVariadicBindParams
    ): Promise<T | null> {
      const safeQuery = `${query.trim()};`;
      return withDB(async (db) => {
        try {
          if (shouldLogQuery(safeQuery)) {
            loggerAdapter.info("Database query", { sql: safeQuery });
          }
          return db.getFirstSync<T>(safeQuery, ...params);
        } catch (error) {
          loggerAdapter.error("Database query failed", {
            ...errorAttributes(error),
            sql: safeQuery,
          });
          throw error;
        }
      });
    },

    async getAllAsync<T>(query: string, ...params: SQLiteVariadicBindParams): Promise<T[]> {
      const safeQuery = `${query.trim()};`;
      return withDB(async (db) => {
        try {
          if (shouldLogQuery(safeQuery)) {
            loggerAdapter.info("Database query", { sql: safeQuery });
          }
          return db.getAllSync<T>(safeQuery, ...params);
        } catch (error) {
          loggerAdapter.error("Database query failed", {
            ...errorAttributes(error),
            sql: safeQuery,
          });
          throw error;
        }
      });
    },

    async execAsync(query: string): Promise<void> {
      const safeQuery = `${query.trim()};`;
      return withDB(async (db) => {
        try {
          if (shouldLogQuery(safeQuery)) {
            loggerAdapter.info("Executing database command", { sql: safeQuery });
          }
          db.execSync(safeQuery);
        } catch (error) {
          loggerAdapter.error("Database command failed", {
            ...errorAttributes(error),
            sql: safeQuery,
          });
          throw error;
        }
      });
    },

    getFirstSync<T>(query: string, ...params: SQLiteVariadicBindParams): T | null {
      const safeQuery = `${query.trim()};`;
      return withDBSync((db) => {
        try {
          if (shouldLogQuery(safeQuery)) {
            loggerAdapter.debug("Sync database query", { sql: safeQuery });
          }
          return db.getFirstSync(safeQuery, ...params);
        } catch (error) {
          loggerAdapter.error("Sync database query failed", {
            ...errorAttributes(error),
            sql: safeQuery,
          });
          throw error;
        }
      });
    },

    getAllSync<T>(query: string, ...params: SQLiteVariadicBindParams): T[] {
      const safeQuery = `${query.trim()};`;
      return withDBSync((db) => {
        try {
          if (shouldLogQuery(safeQuery)) {
            loggerAdapter.debug("Sync database query", { sql: safeQuery });
          }
          return db.getAllSync(safeQuery, ...params);
        } catch (error) {
          loggerAdapter.error("Sync database query failed", {
            ...errorAttributes(error),
            sql: safeQuery,
          });
          throw error;
        }
      });
    },

    mutateDatabaseSync(query: string, ...params: SQLiteVariadicBindParams): SQLiteRunResult {
      const safeQuery = `${query.trim()};`;
      return withDBSync((db) => {
        try {
          if (shouldLogQuery(safeQuery)) {
            loggerAdapter.debug("Sync database mutation", { sql: safeQuery });
          }
          const result = db.runSync(safeQuery, ...params);
          if (shouldLogQuery(safeQuery)) {
            loggerAdapter.debug("Sync mutation result", { row_id: result.lastInsertRowId });
          }
          return result;
        } catch (error) {
          loggerAdapter.error("Sync database mutation failed", {
            ...errorAttributes(error),
            sql: safeQuery,
          });
          throw error;
        }
      });
    },
  };
}

/** Snapshot operations are synchronous while holding the same lock as document writes. */
export function snapshotConnection<T>(work: (db: SQLiteDatabase) => T) {
  return dbLock.runExclusive(() => work(getDatabaseSync()));
}
