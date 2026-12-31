import type { IMigration } from "@sincpro/mobile/domain/database";
import { DomainValidationError } from "@sincpro/mobile/exceptions";

import { DBCursor } from "./connector";

export function replicaKey(company: string, register: string, name: string) {
  if (![company, register, name].every((value) => typeof value === "string" && value.trim()))
    throw new DomainValidationError("Invalid replica identity");
  return JSON.stringify([company, register, name]);
}

async function migrateReplica() {
  await DBCursor.execAsync(`
    CREATE TABLE IF NOT EXISTS mobile_replica (
      stream TEXT PRIMARY KEY, cursor TEXT NOT NULL, confirmed INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS mobile_receipt (
      stream TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(stream,id));
    CREATE TABLE IF NOT EXISTS mobile_conflict (
      stream TEXT NOT NULL, id TEXT NOT NULL, record TEXT NOT NULL, reason TEXT NOT NULL,
      PRIMARY KEY(stream,id));`);
  // Older stores used a per-user key. Merge receipts, but never guess the order of opaque cursors.
  const legacy = await DBCursor.getAllAsync<{ stream: string }>(`
    SELECT stream FROM mobile_replica UNION SELECT stream FROM mobile_receipt
    UNION SELECT stream FROM mobile_conflict`);
  const merged = new Set(legacy.map(({ stream }) => stream));
  for (const { stream } of legacy) {
    const parts = JSON.parse(stream);
    if (!Array.isArray(parts) || parts.length !== 2) continue;
    const [company, register] = JSON.parse(parts[0]);
    const key = replicaKey(company, register, parts[1]);
    await DBCursor.mutateDatabase(
      "UPDATE OR IGNORE mobile_receipt SET stream=? WHERE stream=?",
      key,
      stream,
    );
    await DBCursor.mutateDatabase("DELETE FROM mobile_receipt WHERE stream=?", stream);
    const collision = await DBCursor.getFirstAsync<{ id: string }>(
      `SELECT a.id FROM mobile_conflict a JOIN mobile_conflict b ON a.id=b.id
       WHERE a.stream=? AND b.stream=? AND (a.record<>b.record OR a.reason<>b.reason) LIMIT 1`,
      stream,
      key,
    );
    if (collision)
      throw new DomainValidationError(
        "Conflicting legacy movement decisions require reconciliation",
      );
    await DBCursor.mutateDatabase(
      "UPDATE OR IGNORE mobile_conflict SET stream=? WHERE stream=?",
      key,
      stream,
    );
    await DBCursor.mutateDatabase("DELETE FROM mobile_conflict WHERE stream=?", stream);
    if (merged.has(key)) {
      await DBCursor.mutateDatabase(
        "DELETE FROM mobile_replica WHERE stream IN (?,?)",
        stream,
        key,
      );
    } else {
      await DBCursor.mutateDatabase(
        "UPDATE mobile_replica SET stream=? WHERE stream=?",
        key,
        stream,
      );
    }
    merged.add(key);
  }
}

export const replicaMigration: IMigration = {
  name: "mobile_replica_register",
  tables: ["mobile_replica", "mobile_receipt", "mobile_conflict"],
  migrationFn: migrateReplica,
};

export function prepareReplica() {
  return DBCursor.transaction(migrateReplica);
}
