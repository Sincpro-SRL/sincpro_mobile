import { eventStore } from "@sincpro/mobile/adapters/repositories/sqlite_event_store";
import type { Outbox } from "@sincpro/mobile/domain/repositories/document_store";

import { eventDelivery } from "./delivery";

/** A repository's outbox on a phone: the event store, then the delivery after the commit. */
const sqliteOutboxes = new WeakSet<Outbox>();

export function isEventOutbox(outbox: Outbox) {
  return sqliteOutboxes.has(outbox);
}

export function eventOutbox(): Outbox {
  const outbox: Outbox = {
    save: (stored) => eventStore.add(stored),
    schedule: () => {
      void eventDelivery.drain();
    },
  };
  sqliteOutboxes.add(outbox);
  return outbox;
}
