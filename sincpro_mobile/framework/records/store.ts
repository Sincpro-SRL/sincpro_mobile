import { loggerAdapter } from "@sincpro/client-framework";

/** A view must not turn an accepted write or queue settlement into a failure. */
async function notify(listener: () => void) {
  try {
    await listener();
  } catch (error) {
    loggerAdapter.error("Record observer failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export abstract class SnapshotStore<S extends object> {
  private readonly listeners = new Set<() => void>();
  protected constructor(protected state: S) {}
  readonly snapshot = (): Readonly<S> => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  protected update(change: Partial<S>) {
    this.state = { ...this.state, ...change };
    for (const listener of [...this.listeners]) void notify(listener);
  }
}
