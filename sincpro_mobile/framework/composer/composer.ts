import { loggerAdapter } from "@sincpro/client-framework";

import type { Contribution } from "./extensions";
import type { MobileRuntime } from "./runtime";
import type {
  MenuItem,
  MobileRouter,
  Screen,
  ScreenBinding,
  ScreenRef,
  ScreenToken,
  ScreenVisit,
} from "./screens";

export interface MobileModule {
  readonly id: string;
  readonly enabled?: (runtime: MobileRuntime) => boolean;
  readonly screens?: readonly ScreenBinding[];
  readonly menu?: readonly MenuItem[];
  readonly contributions?: readonly Contribution[];
}

type Entry = { module: MobileModule; binding: ScreenBinding };
type Active = { visit: ScreenVisit; entry: Entry; params: unknown; revoke: () => void };
let sequence = 0;

function register<T>(entries: Map<string, T>, kind: string, id: string, value: T) {
  if (!id.trim() || entries.has(id))
    throw new Error("Duplicate " + kind + " or empty id: " + id);
  entries.set(id, value);
}

/** One registry per authenticated scope. The host alone owns the actual navigation history. */
export function createMobileComposer({
  runtime,
  modules,
  router,
}: {
  runtime: MobileRuntime;
  modules: readonly MobileModule[];
  router: MobileRouter;
}) {
  const installed = new Map<string, MobileModule>();
  const screens = new Map<string, Entry>();
  const menuItems = new Map<string, { module: MobileModule; item: MenuItem }>();
  const active = new Map<string, Active>();
  for (const module of modules) {
    register(installed, "module", module.id, module);
    for (const binding of module.screens ?? [])
      register(screens, "screen", binding.screen.id, { module, binding });
    for (const item of module.menu ?? [])
      register(menuItems, "menu", item.id, { module, item });
  }
  function resolve(screen: ScreenToken) {
    const entry = screens.get(screen.id);
    if (!entry || entry.binding.screen !== screen)
      throw new Error("Unknown screen: " + screen.id);
    return entry;
  }
  for (const { item } of menuItems.values()) resolve(item.screen);
  let stop: (() => void) | undefined;
  function enabled(module: MobileModule) {
    return !runtime.signal.aborted && (module.enabled?.(runtime) ?? true);
  }
  function permitted(entry: Entry, params: unknown) {
    return enabled(entry.module) && entry.binding.screen.allows(runtime, params);
  }
  function guard() {
    for (const { entry, params, revoke } of [...active.values()].reverse()) {
      try {
        if (!runtime.signal.aborted && permitted(entry, params)) continue;
      } catch (error) {
        loggerAdapter.error("Screen access check failed", { error: String(error) });
      }
      try {
        revoke();
      } catch (error) {
        loggerAdapter.error("Screen dismissal failed", { error: String(error) });
      }
    }
  }
  function present(
    screen: ScreenToken,
    params: unknown,
    pending?: {
      signal?: AbortSignal;
      resolve: (value: unknown) => void;
      reject: (error: unknown) => void;
    },
  ) {
    if (runtime.signal.aborted) throw new Error("Disposed mobile runtime");
    const entry = resolve(screen);
    if (!permitted(entry, params)) throw new Error("Unavailable screen: " + screen.id);
    const key = "visit-" + ++sequence;
    const controller = new AbortController();
    let presenting = true;
    let removed = false;
    let afterPresent: (() => void) | undefined;
    const recovery = new Set<() => void>();
    function onRevoke(listener: () => void) {
      if (active.has(key)) recovery.add(listener);
      return () => {
        recovery.delete(listener);
      };
    }
    function revoke() {
      close(undefined, true);
    }
    function close(result?: unknown, revoked = false) {
      if (!active.delete(key)) return;
      if (!active.size) {
        stop?.();
        stop = undefined;
        runtime.signal.removeEventListener("abort", guard);
      }
      pending?.signal?.removeEventListener("abort", visit.cancel);
      if (revoked && !runtime.signal.aborted) {
        for (const save of recovery) {
          if (runtime.signal.aborted) break;
          try {
            save();
          } catch (error) {
            loggerAdapter.error("Screen draft recovery failed", { error: String(error) });
          }
        }
      }
      recovery.clear();
      controller.abort();
      // A synchronous host can finish during present and still fail to mount the route.
      function complete() {
        // Native back before acknowledgement cancels the staged result. A host may also
        // acknowledge our own dismissal from inside dismiss(), which is not a back gesture.
        if (removed) {
          pending?.resolve(undefined);
          return;
        }
        try {
          router.dismiss(visit);
          if (!pending) return;
          const canceled =
            pending.signal?.aborted ||
            runtime.signal.aborted ||
            (result !== undefined && !permitted(entry, params));
          pending.resolve(canceled ? undefined : result);
        } catch (error) {
          if (!pending) throw error;
          pending.reject(error);
        }
      }
      if (presenting) afterPresent = complete;
      else complete();
    }
    const visit: ScreenVisit = {
      key,
      id: screen.id,
      presentation: screen.presentation,
      signal: controller.signal,
      props<P, R>(reference: ScreenRef<P, R>) {
        if (reference !== screen) throw new Error("Different screen: " + reference.id);
        return {
          params: params as P,
          signal: controller.signal,
          cancel: visit.cancel,
          onRevoke,
          finish: (result: R) => {
            if (!active.has(key)) return;
            let allowed: boolean;
            try {
              allowed = permitted(entry, params);
            } catch (error) {
              pending?.reject(error);
              revoke();
              if (!pending) throw error;
              return;
            }
            if (allowed) close(result);
            else revoke();
          },
        };
      },
      cancel: () => close(),
      removed: () => {
        removed = true;
        close();
      },
    };
    if (!active.size) {
      stop = runtime.watch(guard);
      runtime.signal.addEventListener("abort", guard);
    }
    active.set(key, { visit, entry, params, revoke });
    pending?.signal?.addEventListener("abort", visit.cancel);
    try {
      router.present(visit);
    } catch (error) {
      pending?.reject(error);
      visit.removed();
      throw error;
    }
    presenting = false;
    afterPresent?.();
    return visit;
  }
  function open<P, R>(screen: Screen<P, R>, params: NoInfer<P>) {
    return present(screen, params);
  }
  function pick<P, R>(
    screen: Screen<P, R>,
    params: NoInfer<P>,
    { signal }: { signal?: AbortSignal } = {},
  ) {
    return new Promise<R | undefined>((resolve, reject) => {
      if (signal?.aborted) return resolve(undefined);
      present(screen, params, {
        signal,
        resolve: (result) => resolve(result as R | undefined),
        reject,
      });
    });
  }
  function openLink(id: string, raw: unknown) {
    const entry = screens.get(id);
    if (!entry) throw new Error("Unknown screen: " + id);
    if (!enabled(entry.module)) throw new Error("Unavailable screen: " + id);
    const { screen } = entry.binding;
    if (!screen.decode) throw new Error("No public link for " + id);
    return present(screen, screen.decode(raw));
  }
  function menu(group?: string) {
    return [...menuItems.values()]
      .filter(
        ({ module, item }) =>
          (group === undefined || item.group === group) &&
          enabled(module) &&
          permitted(resolve(item.screen), item.params),
      )
      .map(({ module, item }) => ({
        ...item,
        open: () => {
          if (!enabled(module)) throw new Error("Unavailable menu: " + item.id);
          return present(item.screen, item.params);
        },
      }));
  }
  function collect<T>(point: { collect(additions: readonly Contribution[]): T }) {
    return point.collect(
      [...installed.values()].flatMap((module) =>
        enabled(module) ? (module.contributions ?? []) : [],
      ),
    );
  }
  return {
    runtime,
    open,
    pick,
    openLink,
    menu,
    collect,
    find: (key: string) => active.get(key)?.visit,
    binding(visit: ScreenVisit) {
      const current = active.get(visit.key);
      if (current?.visit !== visit) return undefined;
      return current.entry.binding;
    },
  };
}

export type MobileComposer = ReturnType<typeof createMobileComposer>;
