import {
  type DocumentRepository,
  type DocumentUnit,
  sqliteUnitOfWork,
} from "@sincpro/mobile/documents";
import { sql } from "@sincpro/mobile/domain/database";
import type { RemoteEntity } from "@sincpro/mobile/domain/entity/entity";
import { DomainValidationError, StaleAggregate } from "@sincpro/mobile/exceptions";
import { DBCursor } from "@sincpro/mobile/infrastructure/database";

import { type OfflineAccess, ownerKey } from "./session";

export interface ReplicaPage<T> {
  readonly after: string | null;
  readonly cursor: string;
  readonly entries: readonly { id: string; value: T }[];
}

export interface ReplicaConflict {
  readonly record: string;
  readonly reason: string;
}

export enum PageResult {
  APPLIED = "applied",
  REPLAY = "replay",
}

export async function prepareReplica() {
  await DBCursor.execAsync(`
    CREATE TABLE IF NOT EXISTS mobile_replica (
      stream TEXT PRIMARY KEY, cursor TEXT NOT NULL, confirmed INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS mobile_receipt (
      stream TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(stream,id));
    CREATE TABLE IF NOT EXISTS mobile_conflict (
      stream TEXT NOT NULL, id TEXT NOT NULL, record TEXT NOT NULL, reason TEXT NOT NULL,
      PRIMARY KEY(stream,id));`);
}

/** Reuse as an ApplicationService dependency. A session change aborts the whole unit. */
export function authorizedUnit<T>(
  access: OfflineAccess,
  work: (unit: DocumentUnit) => Promise<T>,
) {
  access.check();
  return sqliteUnitOfWork(
    async (unit) => {
      access.check();
      return work(unit);
    },
    () => access.check(),
  );
}

export class Replica {
  private readonly stream: string;
  constructor(
    private readonly access: OfflineAccess,
    name: string,
  ) {
    if (!name.trim()) throw new DomainValidationError("Missing stream");
    this.stream = JSON.stringify([ownerKey(access.owner), name]);
  }

  status() {
    return authorizedUnit(this.access, async ({ sql: tx }) => {
      const state = tx.first<{ cursor: string; confirmed: number }>(
        sql`SELECT cursor,confirmed FROM mobile_replica WHERE stream=${this.stream}`,
      );
      const conflicts = tx.all<ReplicaConflict & { id: string }>(
        sql`SELECT id,record,reason FROM mobile_conflict WHERE stream=${this.stream} ORDER BY rowid`,
      );
      return {
        cursor: state?.cursor ?? null,
        confirmed: state?.confirmed ?? null,
        conflicts,
      };
    });
  }

  apply<T>(
    page: ReplicaPage<T>,
    accept: (unit: DocumentUnit, value: T, id: string) => Promise<ReplicaConflict | void>,
  ) {
    return authorizedUnit(this.access, async (unit) => {
      const tx = unit.sql;
      const { after, cursor } = page;
      if (typeof cursor !== "string" || !cursor.trim() || cursor === after)
        throw new DomainValidationError("Invalid replica cursor");
      const current =
        tx.first<{ cursor: string }>(
          sql`SELECT cursor FROM mobile_replica WHERE stream=${this.stream}`,
        )?.cursor ?? null;
      if (current === cursor) return PageResult.REPLAY;
      if (current !== after) throw new StaleAggregate("Out-of-order replica page");
      for (const { id, value } of page.entries) {
        this.access.check();
        if (typeof id !== "string" || !id.trim())
          throw new DomainValidationError("Missing movement identity");
        if (
          !tx.run(
            sql`INSERT OR IGNORE INTO mobile_receipt(stream,id) VALUES(${this.stream},${id})`,
          ).changes
        )
          continue;
        const conflict = await accept(unit, value, id);
        if (conflict)
          tx.run(
            sql`INSERT INTO mobile_conflict(stream,id,record,reason) VALUES(${this.stream},${id},${conflict.record},${conflict.reason})`,
          );
      }
      tx.run(
        sql`INSERT OR REPLACE INTO mobile_replica(stream,cursor,confirmed) VALUES(${this.stream},${cursor},${Date.now()})`,
      );
      return PageResult.APPLIED;
    });
  }

  resolve(
    id: string,
    decide: (unit: DocumentUnit, conflict: ReplicaConflict) => Promise<void>,
  ) {
    return authorizedUnit(this.access, async (unit) => {
      const conflict = unit.sql.first<ReplicaConflict>(
        sql`SELECT record,reason FROM mobile_conflict WHERE stream=${this.stream} AND id=${id}`,
      );
      if (!conflict) throw new StaleAggregate("Conflict already resolved");
      await decide(unit, conflict);
      unit.sql.run(sql`DELETE FROM mobile_conflict WHERE stream=${this.stream} AND id=${id}`);
    });
  }
}

export enum ReplicaBlockage {
  LOCAL_EDIT = "local_edit",
  REMOTE_DELETE = "remote_delete",
}

/** A remote tombstone is represented by null. The caller maps the scoped local UUID. */
export async function reconcileDocument<T extends RemoteEntity>(
  repository: DocumentRepository<T>,
  uuid: string,
  incoming: T | null,
): Promise<ReplicaConflict | void> {
  if (!uuid.trim() || (incoming && incoming.uuid !== uuid))
    throw new DomainValidationError("Replica document identity mismatch");
  const local = await repository.get(uuid);
  if (local?.isDirty)
    return {
      record: uuid,
      reason: incoming ? ReplicaBlockage.LOCAL_EDIT : ReplicaBlockage.REMOTE_DELETE,
    };
  if (incoming) await repository.pull(local, incoming);
  else if (local) await repository.remove(local);
}
