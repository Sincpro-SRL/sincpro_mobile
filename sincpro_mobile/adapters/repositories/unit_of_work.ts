import type { Entity } from "@sincpro/mobile/domain/entity/entity";
import type { AnyClass } from "@sincpro/mobile/domain/entity/relations";
import type { Outbox } from "@sincpro/mobile/domain/repositories/document_store";
import { DomainAppError } from "@sincpro/mobile/exceptions";
import {
  onConnection,
  type SqliteTransaction,
} from "@sincpro/mobile/infrastructure/database/connector";
import { isEventOutbox } from "@sincpro/mobile/infrastructure/events/outbox";

import {
  applicationRepositories,
  type DocumentRepository,
  RepositoryScope,
} from "./documents";
import { SqliteDocumentStore } from "./sqlite_document_store";
import { eventStore } from "./sqlite_event_store";

export interface DocumentUnit {
  readonly sql: SqliteTransaction;
  repository<T extends Entity>(type: AnyClass<T>): DocumentRepository<T>;
}

/** Bind every participating store and the event outbox to the same connection. */
export async function sqliteUnitOfWork<T>(
  work: (unit: DocumentUnit) => Promise<T>,
  beforeCommit?: () => void,
): Promise<T> {
  let scope: RepositoryScope | undefined;
  let delivery: Outbox | undefined;
  let result: T;
  try {
    result = await onConnection(async (sql, cursor) => {
      const unit = new RepositoryScope(
        applicationRepositories,
        (store) => {
          if (!(store instanceof SqliteDocumentStore))
            throw new DomainAppError("Expected a SQLite document store");
          return store.within(cursor);
        },
        (outbox) => {
          if (!isEventOutbox(outbox))
            throw new DomainAppError("Expected a SQLite event outbox");
          return {
            save: (stored) => eventStore.add(stored, cursor),
            schedule() {
              delivery = outbox;
            },
          };
        },
      );
      scope = unit;
      return work({ sql, repository: (type) => unit.of(type) });
    }, beforeCommit);
  } catch (error) {
    scope?.undo();
    throw error;
  }
  scope?.changes.publish();
  delivery?.schedule();
  return result;
}
