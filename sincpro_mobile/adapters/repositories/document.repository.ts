import type { Entity } from "@sincpro/mobile/domain/entity/entity";
import type { AnyClass } from "@sincpro/mobile/domain/entity/relations";
import { StoreMode } from "@sincpro/mobile/domain/repositories/document_store";
import { eventOutbox } from "@sincpro/mobile/infrastructure/events/outbox";

import { type DocumentRepository, documents, type DocumentSpec } from "./documents";
import { SqliteDocumentStore } from "./sqlite_document_store";

export {
  DocumentRepository,
  type RepositoryClass,
  type RepositoryOptions,
} from "./documents";

/**
 * The repository of `type` over the SQLite table `table`: every read and write of a document,
 * its hooks, its outbox (`StoreMode.RELAY`) and its promoted columns. `repository` is a class of
 * one's own extending `DocumentRepository` — where a domain names its questions, over all the
 * repository already answers:
 *
 *     class Tickets extends DocumentRepository<Ticket> {
 *       open(asked: CriteriaFor<Ticket> = {}) {
 *         return this.search(criteria<Ticket>().selection(["state", "=", "open"]).merge(asked));
 *       }
 *     }
 *     export const tickets = sqliteDocuments(Ticket, "tickets", { repository: Tickets });
 */
export function sqliteDocuments<
  T extends Entity,
  R extends DocumentRepository<T> = DocumentRepository<T>,
>(type: AnyClass<T>, table: string, spec: DocumentSpec<T, R> = {}): R {
  const outbox = spec.outbox ?? (spec.mode === StoreMode.RELAY ? eventOutbox() : undefined);
  return documents(
    type,
    { ...spec, outbox },
    (names, integers) => new SqliteDocumentStore(table, names, integers),
  );
}
