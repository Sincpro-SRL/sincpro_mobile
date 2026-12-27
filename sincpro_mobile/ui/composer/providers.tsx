import type {
  Contribution,
  MobileComposer,
  MobileRuntime,
  ScreenProps,
  ScreenVisit,
  StateKey,
} from "@sincpro/mobile/composer";
import {
  type ComponentType,
  createContext,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
} from "react";

const RuntimeContext = createContext<MobileRuntime | null>(null);
const ComposerContext = createContext<MobileComposer | null>(null);

export function RuntimeProvider({
  runtime,
  children,
}: {
  runtime: MobileRuntime;
  children: ReactNode;
}) {
  return <RuntimeContext.Provider value={runtime}>{children}</RuntimeContext.Provider>;
}

export function ComposerProvider({
  composer,
  children,
}: {
  composer: MobileComposer;
  children: ReactNode;
}) {
  return (
    <ComposerContext.Provider value={composer}>
      <RuntimeProvider runtime={composer.runtime}>{children}</RuntimeProvider>
    </ComposerContext.Provider>
  );
}

export function useRuntime() {
  const runtime = useContext(RuntimeContext);
  if (!runtime) throw new Error("Missing RuntimeProvider or ComposerProvider");
  return runtime;
}

export function useComposer() {
  const composer = useContext(ComposerContext);
  const runtime = useRuntime();
  if (!composer || composer.runtime !== runtime)
    throw new Error("Missing ComposerProvider for this runtime");
  return composer;
}

export function useRuntimeState<T>(key: StateKey<T>): T {
  const runtime = useRuntime();
  const subscribe = useCallback(
    (listener: () => void) => runtime.subscribe(key, listener),
    [runtime, key],
  );
  const read = () => runtime.get(key);
  return useSyncExternalStore(subscribe, read, read);
}

export function useMenu(group?: string) {
  const composer = useComposer();
  const read = useMemo(
    () => composer.runtime.select(() => composer.menu(group)),
    [composer, group],
  );
  return useSyncExternalStore(composer.runtime.watch, read, read);
}

export function useContributions<T>(point: {
  collect(additions: readonly Contribution[]): T;
}) {
  const composer = useComposer();
  const read = useMemo(
    () => composer.runtime.select(() => composer.collect(point)),
    [composer, point],
  );
  return useSyncExternalStore(composer.runtime.watch, read, read);
}

/** Optional renderer inside a host route. Native dismissal must be acknowledged by the host. */
export function ScreenOutlet({
  visit,
  fallback = null,
  unavailable = null,
}: {
  visit: ScreenVisit;
  fallback?: ReactNode;
  unavailable?: ReactNode;
}) {
  const composer = useComposer();
  const subscribe = useCallback(
    (listener: () => void) => {
      visit.signal.addEventListener("abort", listener);
      return () => visit.signal.removeEventListener("abort", listener);
    },
    [visit],
  );
  const read = () => composer.binding(visit);
  const binding = useSyncExternalStore(subscribe, read, read);
  if (!binding?.view) return unavailable;
  // bind() checked the component's parameters and result against this exact screen.
  const View = binding.view as ComponentType<ScreenProps<unknown, unknown>>;
  const props = visit.props(binding.screen);
  return (
    <Suspense fallback={fallback} key={visit.key}>
      <View {...props} />
    </Suspense>
  );
}
