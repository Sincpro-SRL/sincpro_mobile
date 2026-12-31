/** An opaque generation changes even when the same operator signs in again. */
export interface ServiceSession {
  snapshot(): symbol | null;
  subscribe(listener: () => void): () => void;
}

export class SessionGeneration implements ServiceSession {
  private readonly listeners = new Set<() => void>();
  private current: symbol | null = null;
  readonly snapshot = () => this.current;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  change(active: boolean) {
    this.current = active ? Symbol() : null;
    for (const listener of this.listeners) listener();
  }
}

export const applicationSession = new SessionGeneration();
applicationSession.change(true);
