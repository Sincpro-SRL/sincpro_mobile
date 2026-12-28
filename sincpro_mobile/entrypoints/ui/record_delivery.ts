import type { StoredMessage } from "@sincpro/client-framework";
import { eventStore } from "@sincpro/mobile/adapters/repositories/sqlite_event_store";
import { UIEventBus } from "@sincpro/mobile/infrastructure/ui/UIEventBus";
import { type DeliveryStatus, RecordDelivery } from "@sincpro/mobile/records";

function statusOf(row: Pick<StoredMessage, "state" | "failures">): DeliveryStatus {
  if (row.state !== "set_aside") return row.state;
  if (row.failures.some((failure) => failure.kind === "unknown_outcome")) return "unknown";
  return row.failures.some((f) => f.kind === "conflict") ? "conflict" : "rejected";
}

/** Create after bootstrap. A pruned message cannot prove acceptance. */
export function storedRecordDelivery(name: string) {
  return new RecordDelivery({
    async read(id) {
      const [row] = await eventStore.byIds([id]);
      return row?.name === name ? statusOf(row) : "unknown";
    },
    follow(id, receive) {
      const settled = UIEventBus.on<StoredMessage | undefined>(
        name,
        (message) => {
          if (message?.envelope?.id === id) receive(statusOf(message));
        },
        { debounce: false },
      );
      const retried = eventStore.onRetry((messageId, eventName) => {
        if (messageId === id && eventName === name) receive("pending");
      });
      return () => {
        settled();
        retried();
      };
    },
  });
}
