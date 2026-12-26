import { SnapshotStore } from "./store";

export type DeliveryStatus = "pending" | "delivered" | "conflict" | "rejected" | "unknown";
export interface DeliverySource {
  read(id: string): Promise<DeliveryStatus>;
  follow?: (id: string, receive: (status: DeliveryStatus) => void) => () => void;
}
export interface RecordDeliveryState {
  id?: string;
  status: DeliveryStatus | "local" | "reading";
  error?: unknown;
}

/** Observe one durable message. The domain retains its id alongside the local revision. */
export class RecordDelivery extends SnapshotStore<RecordDeliveryState> {
  private generation = 0;
  private off?: () => void;
  constructor(private readonly source: DeliverySource) {
    super({ status: "local" });
  }
  async track(id?: string) {
    const current = ++this.generation;
    const previous = this.off;
    this.off = undefined;
    previous?.();
    if (current !== this.generation) return;
    this.update({ id, status: id === undefined ? "local" : "reading", error: undefined });
    if (id === undefined || current !== this.generation) return;
    let heard = false;
    try {
      const stop = this.source.follow?.(id, (status) => {
        if (current !== this.generation) return;
        heard = true;
        this.update({ status, error: undefined });
      });
      if (current !== this.generation) {
        stop?.();
        return;
      }
      this.off = stop;
      const status = await this.source.read(id);
      if (current === this.generation && !heard) this.update({ status });
    } catch (error) {
      if (current === this.generation && !heard) this.update({ status: "unknown", error });
    }
  }
  refresh() {
    return this.track(this.state.id);
  }
  dispose() {
    void this.track();
  }
}
