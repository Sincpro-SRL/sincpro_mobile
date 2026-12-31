import {
  type ChangeFeed,
  type Command,
  type CommandBus,
  processChanges,
  valuesOf,
} from "@sincpro/client-framework";
import { useCallback, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";

interface Outcome<R> {
  response?: R;
  error?: unknown;
}

export function useRunning<A extends unknown[], R>(
  action: (...args: A) => Promise<R>,
  scope?: unknown,
) {
  const active = useRef<symbol | null>(null);
  const [state, setState] = useState<Outcome<R> & { busy: boolean; scope?: unknown }>({
    busy: false,
  });
  useLayoutEffect(
    () => () => {
      active.current = null;
    },
    [scope],
  );
  const reset = useCallback(() => {
    if (!active.current) setState({ busy: false });
  }, []);
  const run = useCallback(
    async (...args: A) => {
      if (active.current) return;
      const ticket = Symbol();
      active.current = ticket;
      setState({ busy: true, scope });
      let outcome: Outcome<R>;
      try {
        outcome = { response: await action(...args) };
      } catch (error) {
        outcome = { error };
      }
      if (active.current !== ticket) return;
      active.current = null;
      setState({ busy: false, scope, ...outcome });
      return outcome.response;
    },
    [action, scope],
  );
  const current = Object.is(state.scope, scope) ? state : undefined;
  return {
    run,
    reset,
    busy: current?.busy ?? false,
    response: current?.response,
    error: current?.error,
  };
}

type Answer<C> = C extends Command<infer R> ? R : never;

export function useServiceCommand<C extends Command<unknown>>(
  bus: CommandBus,
  type: abstract new (...args: never[]) => C,
) {
  const scope = useMemo(() => ({ bus, type }), [bus, type]);
  const { run, ...state } = useRunning(async (command: C) => {
    if (!(command instanceof type)) throw new TypeError("Unexpected Command");
    return bus.execute(command as Command<Answer<C>>);
  }, scope);
  return { ...state, execute: run };
}

export enum ServiceQueryStatus {
  DISABLED = "disabled",
  LOADING = "loading",
  READY = "ready",
  FAILED = "failed",
}
export interface ServiceQueryOptions {
  enabled?: boolean;
  follows?: readonly { model: string; key?: string | number }[];
  changes?: ChangeFeed;
}

export function useServiceQuery<R>(
  bus: CommandBus,
  command: Command<R>,
  { enabled = true, follows = [], changes = processChanges }: ServiceQueryOptions = {},
) {
  const [revision, refetch] = useReducer((n: number) => n + 1, 0);
  const latest = useRef(command);
  useLayoutEffect(() => {
    latest.current = command;
  }, [command]);
  const type = command.constructor;
  const inputs = JSON.stringify(valuesOf(command));
  const watch = JSON.stringify(follows);
  const request = useMemo(
    () => ({ bus, type, inputs, enabled, watch, changes, revision }),
    [bus, type, inputs, enabled, watch, changes, revision],
  );
  const [result, setResult] = useState<
    Outcome<R> & { request: typeof request; status: ServiceQueryStatus }
  >();
  useLayoutEffect(() => {
    if (!request.enabled) return;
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
