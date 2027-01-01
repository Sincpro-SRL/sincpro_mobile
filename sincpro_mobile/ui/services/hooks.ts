import {
  type ChangeFeed,
  type Command,
  type CommandBus,
  processChanges,
  type Query,
  valuesOf,
} from "@sincpro/client-framework";
import { requireQuery } from "@sincpro/mobile/domain/reads/queries";
import { DomainUserError } from "@sincpro/mobile/exceptions";
import {
  applicationSession,
  type ServiceSession,
} from "@sincpro/mobile/framework/service_session";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
export type { ServiceSession } from "@sincpro/mobile/framework/service_session";

interface Outcome<R> {
  response?: R;
  error?: unknown;
}

export interface ServiceScope {
  session?: ServiceSession;
  scope?: unknown;
}

function useGeneration({ session = applicationSession, scope }: ServiceScope) {
  const generation = useSyncExternalStore(
    session.subscribe,
    session.snapshot,
    session.snapshot,
  );
  return useMemo(() => ({ session, scope, generation }), [session, scope, generation]);
}

export function useRunning<A extends unknown[], R>(
  action: (...args: A) => Promise<R>,
  options: ServiceScope = {},
) {
  const scope = useGeneration(options);
  const active = useRef<symbol | null>(null);
  const mounted = useRef<typeof scope | null>(null);
  const [state, setState] = useState<Outcome<R> & { busy: boolean; scope?: typeof scope }>({
    busy: false,
  });
  useLayoutEffect(() => {
    mounted.current = scope;
    return () => {
      active.current = null;
      mounted.current = null;
    };
  }, [scope]);
  const reset = useCallback(() => {
    if (!active.current && mounted.current === scope) setState({ busy: false });
  }, [scope]);
  const run = useCallback(
    async (...args: A): Promise<R> => {
      const valid = () =>
        mounted.current === scope &&
        scope.generation !== null &&
        scope.session.snapshot() === scope.generation;
      if (!valid()) throw new DomainUserError("Session unavailable");
      if (active.current) throw new DomainUserError("Command already running");
      const ticket = Symbol();
      active.current = ticket;
      setState({ busy: true, scope });
      let response: R;
      try {
        response = await action(...args);
      } catch (error) {
        if (active.current === ticket) {
          active.current = null;
          if (valid()) setState({ busy: false, error, scope });
        }
        throw error;
      }
      if (active.current !== ticket || !valid())
        throw new DomainUserError("Session changed while executing");
      active.current = null;
      setState({ busy: false, response, scope });
      return response;
    },
    [action, scope],
  );
  const current = state.scope === scope ? state : undefined;
  return {
    run,
    reset,
    busy: current?.busy ?? false,
    response: current?.response,
    error: current?.error,
    enabled: scope.generation !== null,
  };
}

type Answer<C> = C extends Command<infer R> ? R : never;

export function useServiceCommand<C extends Command<unknown>>(
  bus: CommandBus,
  type: abstract new (...args: never[]) => C,
  options: ServiceScope = {},
) {
  const scope = useMemo(
    () => ({ bus, type, key: options.scope }),
    [bus, type, options.scope],
  );
  const { run, ...state } = useRunning(
    async (command: C) => {
      if (!(command instanceof type)) throw new TypeError("Unexpected Command");
      return bus.execute(command as Command<Answer<C>>);
    },
    { scope, session: options.session },
  );
  return { ...state, execute: run };
}

export enum ServiceQueryStatus {
  DISABLED = "disabled",
  LOADING = "loading",
  READY = "ready",
  FAILED = "failed",
}
export interface ServiceQueryOptions extends ServiceScope {
  enabled?: boolean;
  follows?: readonly { model: string; key?: string | number }[];
  changes?: ChangeFeed;
}

export function useServiceQuery<R>(
  bus: CommandBus,
  command: Query<R>,
  {
    enabled: requested = true,
    follows = [],
    changes = processChanges,
    ...options
  }: ServiceQueryOptions = {},
) {
  requireQuery(command);
  const scope = useGeneration(options);
  const enabled = requested && scope.generation !== null;
  const [revision, refetch] = useReducer((n: number) => n + 1, 0);
  const latest = useRef(command);
  useLayoutEffect(() => {
    latest.current = command;
  }, [command]);
  const type = command.constructor;
  const entity =
    "entity" in command && typeof command.entity === "function" ? command.entity : undefined;
  const inputs = JSON.stringify(valuesOf(command));
  const watch = JSON.stringify(follows);
  const request = useMemo(
    () => ({ bus, type, entity, inputs, enabled, watch, changes, revision, scope }),
    [bus, type, entity, inputs, enabled, watch, changes, revision, scope],
  );
  const [result, setResult] = useState<
    Outcome<R> & { request: typeof request; status: ServiceQueryStatus }
  >();
  useLayoutEffect(() => {
    if (!request.enabled || request.scope.session.snapshot() !== request.scope.generation)
      return;
    const targets: NonNullable<ServiceQueryOptions["follows"]> = JSON.parse(request.watch);
    const stop = targets.length
      ? request.changes.follow(({ entities, keys }) => {
          if (
            targets.some(
              ({ model, key }) =>
                entities.includes(model) &&
                (key === undefined ||
                  !keys[model]?.length ||
                  keys[model].includes(String(key))),
            )
          )
            refetch();
        })
      : undefined;
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      try {
        const response = await request.bus.execute(latest.current, { signal });
        if (!signal.aborted)
          setResult({ request, status: ServiceQueryStatus.READY, response });
      } catch (error) {
        if (!signal.aborted) setResult({ request, status: ServiceQueryStatus.FAILED, error });
      }
    }
    void read();
    return () => {
      stop?.();
      controller.abort();
    };
  }, [request]);
  const current = result?.request === request ? result : undefined;
  const status =
    current?.status ?? (enabled ? ServiceQueryStatus.LOADING : ServiceQueryStatus.DISABLED);
  return { status, response: current?.response, error: current?.error, refetch };
}
