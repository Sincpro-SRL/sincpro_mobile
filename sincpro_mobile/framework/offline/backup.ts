import { DomainValidationError } from "@sincpro/mobile/exceptions";
import { snapshotConnection } from "@sincpro/mobile/infrastructure/database/connector";
import {
  aesDecryptAsync,
  aesEncryptAsync,
  type AESEncryptionKey,
  AESSealedData,
} from "expo-crypto";
import {
  backupDatabaseSync,
  deserializeDatabaseSync,
  openDatabaseSync,
  type SQLiteDatabase,
} from "expo-sqlite";

import { type OfflineAccess, ownerKey } from "./session";

export interface BackupOptions {
  readonly access: OfflineAccess;
  readonly key: AESEncryptionKey;
  readonly schema: number;
  /** Verify the installation's own company/register metadata in the snapshot. */
  belongsTo(db: Pick<SQLiteDatabase, "getFirstSync">, owner: OfflineAccess["owner"]): boolean;
}

function context({ access, schema }: BackupOptions) {
  access.check();
  if (!Number.isSafeInteger(schema) || schema < 0)
    throw new DomainValidationError("Invalid backup schema");
  return new TextEncoder().encode(
    JSON.stringify(["mobile.sqlite.v1", ownerKey(access.owner), schema]),
  );
}

function verify(db: SQLiteDatabase, options: BackupOptions) {
  options.access.check();
  if (
    db.getFirstSync<{ integrity_check: string }>("PRAGMA integrity_check")
      ?.integrity_check !== "ok" ||
    db.getFirstSync("PRAGMA foreign_key_check") ||
    db.getFirstSync<{ user_version: number }>("PRAGMA user_version")?.user_version !==
      options.schema ||
    options.belongsTo(db, options.access.owner) !== true
  )
    throw new DomainValidationError("Invalid database or backup owner");
}

export async function exportBackup(options: BackupOptions) {
  const additionalData = context(options);
  const bytes = await snapshotConnection((sourceDatabase) => {
    options.access.check();
    const copy = openDatabaseSync(":memory:", { useNewConnection: true });
    try {
      backupDatabaseSync({ sourceDatabase, destDatabase: copy });
      copy.execSync("PRAGMA query_only=ON");
      verify(copy, options);
      const data = copy.serializeSync();
      // sqlite3_deserialize requires rollback-journal format for an in-memory copy.
      if (data[18] === 2 && data[19] === 2) {
        data[18] = 1;
        data[19] = 1;
      }
      return data;
    } finally {
      copy.closeSync();
    }
  });
  try {
    const sealed = await aesEncryptAsync(bytes, options.key, { additionalData });
    const result = await sealed.combined();
    options.access.check();
    return result;
  } finally {
    bytes.fill(0);
  }
}

/** Recovery into a clean installation only. Never overwrite live data. */
export async function restoreBackup(options: BackupOptions, archive: Uint8Array) {
  const additionalData = context(options);
  const bytes = await aesDecryptAsync(AESSealedData.fromCombined(archive), options.key, {
    additionalData,
  });
  try {
    await snapshotConnection((destDatabase) => {
      options.access.check();
      if (
        destDatabase.getFirstSync(
          "SELECT name FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' LIMIT 1",
        )
      )
        throw new DomainValidationError("Restore requires an empty installation");
      const sourceDatabase = deserializeDatabaseSync(bytes);
      try {
        sourceDatabase.execSync("PRAGMA query_only=ON");
        verify(sourceDatabase, options);
        options.access.check();
        backupDatabaseSync({ sourceDatabase, destDatabase });
      } finally {
        sourceDatabase.closeSync();
      }
    });
  } finally {
    bytes.fill(0);
  }
}

/** Stage a separate file so a failed upload never replaces the last verified copy. */
export interface BackupDestination {
  stage(archive: Uint8Array): Promise<{
    read(): Promise<Uint8Array>;
    publish(verifiedAt: number): Promise<void>;
    discard(): Promise<void>;
  }>;
}

/** Called by the same Command from a manual action or scheduledJob. */
export async function saveBackup(options: BackupOptions, destination: BackupDestination) {
  const archive = await exportBackup(options);
  options.access.check();
  const staged = await destination.stage(Uint8Array.from(archive));
  try {
    options.access.check();
    const stored = await staged.read();
    if (stored.length !== archive.length || !archive.every((value, i) => value === stored[i]))
      throw new DomainValidationError("Incomplete backup");
    options.access.check();
    const verifiedAt = Date.now();
    await staged.publish(verifiedAt);
    return verifiedAt;
  } catch (error) {
    await staged.discard();
    throw error;
  }
}
