import {
  type RecordChange,
  RecordConflict,
  type RecordKey,
  RecordNotFound,
  type RecordPage,
  type RecordRepository,
} from "@sincpro/client-framework";
import type { Criteria } from "@sincpro/criteria";
import type { Entity } from "@sincpro/mobile/domain/entity/entity";

import type { DocumentRepository } from "./documents";

/**
 * The documents of an entity as the records a list and a form read and write: the interface that a
 * service, another company's API and rows in memory answer too (client-framework's
 * `RecordRepository`), so the same screen works over any of them, on a phone and in a browser.
 *
 *     const tickets = sqliteDocuments(Ticket, "tickets");
 *     const ticketEntity = entity<Ticket>("support:ticket", { model: "Ticket", meta: metaOf(Ticket) });
 *     export const supportTickets = records(ticketEntity, new DocumentRecords(tickets));
 *
 * A record is the entity itself, with its methods. It opens by its key (`DEFAULT_GET_ID`), and one that
 * is a number says so: `new DocumentRecords<Installment, number>(installments)`. What is stored is read
 * again and changed there, so the one on screen is never touched, and one stored since it was read is
 * a conflict.
 */
export class DocumentRecords<
  T extends Entity,
  Key extends RecordKey = string,
> implements Required<Omit<RecordRepository<T, Key>, "group">> {
  private readonly type: typeof Entity;

  constructor(private readonly documents: DocumentRepository<T>) {
    this.type = documents.type as unknown as typeof Entity;
  }

  async search(criteria: Criteria<T>): Promise<RecordPage<T>> {
    const page = await this.documents.search(criteria);
    return { rows: page.toArray(), cursor: page.cursor, count: page.total };
  }

  async get(key: Key): Promise<T | null> {
    const field = this.type.DEFAULT_GET_ID();
    if (field === "uuid") return this.documents.get(String(key));
    // The key's name is the entity's own, a string: criteria types it as a field of T.
    const selection = { field, operator: "=", value: key } as Criteria<T>["selection"];
    return this.documents.first({ selection });
  }

  async create(values: Partial<T>): Promise<T> {
    const made = this.type.obj<T>(values);
    await this.documents.save(made);
    return made;
  }

  async save({ key, original, values }: RecordChange<T, Key>): Promise<T> {
    const stored = await this.documents.get(original.uuid);
    if (stored === null) throw new RecordNotFound(this.type.name, key);
    if (stored.version !== original.version) throw new RecordConflict(this.type.name, key);
    Object.assign(stored, values);
    await this.documents.save(stored);
    return stored;
  }

  /** One that is already gone is gone: asked again after no answer came, it is the same. */
  async delete(key: Key): Promise<void> {
    const found = await this.get(key);
    if (found !== null) await this.documents.remove(found);
  }
}
