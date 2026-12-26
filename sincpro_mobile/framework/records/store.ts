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
    for (const listener of this.listeners) listener();
  }
}
