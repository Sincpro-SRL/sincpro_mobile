import { type ChangeFeed, changeFeed, loggerAdapter } from "@sincpro/client-framework";

export interface StateKey<T> {
  readonly name: string;
  readonly initial: () => T;
}

/** Export a key once. Its object identity is local to the module, even if names collide. */
export function defineState<T>(name: string, initial: () => T): StateKey<T> {
  return Object.freeze({ name, initial });
}

type Listener = () => void;

async function notify(listener: Listener) {
  try {
    await listener();
  } catch (error) {
    loggerAdapter.error("Runtime subscriber failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function createRuntime({ changes = changeFeed() }: { changes?: ChangeFeed } = {}) {
  const controller = new AbortController();
  const values = new Map<StateKey<unknown>, unknown>();
  const listeners = new Map<StateKey<unknown>, Set<Listener>>();
  const watchers = new Set<Listener>();
  let version = 0;
  function check() {
    if (controller.signal.aborted) throw new Error("Disposed mobile runtime");
  }
  function get<T>(key: StateKey<T>): T {
    check();
    if (!values.has(key)) values.set(key, key.initial());
    return values.get(key) as T;
  }
  function set<T>(key: StateKey<T>, value: NoInfer<T>) {
    if (Object.is(get(key), value)) return;
    values.set(key, value);
    version++;
    for (const listener of [...watchers, ...(listeners.get(key) ?? [])]) {
      if (controller.signal.aborted) break;
      void notify(listener);
    }
  }
  function subscribe<T>(key: StateKey<T>, listener: Listener) {
    check();
    const group = listeners.get(key) ?? new Set<Listener>();
    listeners.set(key, group);
    group.add(listener);
    return () => {
      group.delete(listener);
    };
  }
  function watch(listener: Listener) {
    check();
    watchers.add(listener);
    return () => {
      watchers.delete(listener);
    };
  }
  return {
    changes,
    signal: controller.signal,
    get,
    set,
    subscribe,
    watch,
    /** Cached snapshot for useSyncExternalStore, including projections that return arrays. */
    select<T>(project: () => T) {
      let revision = -1;
      let value: T;
      return () => {
        check();
        if (revision !== version) {
          const current = version;
          value = project();
          revision = current;
        }
        return value;
      };
    },
    update<T>(key: StateKey<T>, change: (current: T) => NoInfer<T>) {
      set(key, change(get(key)));
    },
    dispose() {
      if (controller.signal.aborted) return;
      controller.abort();
      watchers.clear();
      listeners.clear();
      values.clear();
    },
  };
}
export type MobileRuntime = ReturnType<typeof createRuntime>;
