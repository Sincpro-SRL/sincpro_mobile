import {
  bindableOperations,
  type OperationOptions,
  type OperationTransport,
  type RemoteOperation,
  SCREENS,
} from "@sincpro/client-framework";
import { DomainAppError } from "@sincpro/mobile/exceptions";
import { Mutex } from "async-mutex";

import { composeOperations, type OperationProvider } from "./providers";

export type ExecutionProfile = "offline" | "offline-first" | "online" | "hybrid";
export type OperationAuthority = "local" | "replicated" | "deferred" | "remote";

export interface RuntimeProvider extends OperationProvider {
  readonly name: string;
  /** Where acceptance happens. A replicated write commits locally. A deferred one still needs acceptance. */
  readonly authority: OperationAuthority;
  start?(): Promise<void>;
  suspend?(): Promise<void>;
  resume?(): Promise<void>;
  stop?(): Promise<void>;
}

const allowed: Record<ExecutionProfile, readonly OperationAuthority[]> = {
  offline: ["local"],
  "offline-first": ["local", "replicated", "deferred"],
  online: ["remote"],
  hybrid: ["local", "replicated", "deferred", "remote"],
};

type Phase =
  | "idle"
  | "starting"
  | "ready"
  | "suspending"
  | "suspended"
  | "resuming"
  | "stopping"
  | "failed";

/** An app owns the lifecycle. No dependency on React, native code, network or SQLite. */
export function operationRuntime(
  profile: ExecutionProfile,
  required: readonly RemoteOperation[],
  providers: readonly RuntimeProvider[],
) {
  const routes = new Map<string, { provider: string; authority: OperationAuthority }>();
  const names = new Set<string>();
  const engines = [...providers];
  for (const provider of engines) {
    if (!provider.name.trim() || names.has(provider.name))
      throw new DomainAppError("Invalid or duplicate provider name");
    names.add(provider.name);
    if (!allowed[profile].includes(provider.authority))
      throw new DomainAppError(`Provider ${provider.name} is incompatible with ${profile}`);
    for (const operation of provider.operations) {
      if (provider.authority === "deferred" && operation.query)
        throw new DomainAppError("A query cannot be deferred");
      routes.set(operation.identity, {
        provider: provider.name,
        authority: provider.authority,
      });
    }
  }
  const dispatch = composeOperations(engines, required);
  const lock = new Mutex();
  const active = new Set<Promise<unknown>>();
  const opened = new Set<RuntimeProvider>();
  let phase: Phase = "idle";
  const transport: OperationTransport = bindableOperations({
    ...(dispatch[SCREENS] ? { [SCREENS]: true as const } : {}),
    async call<T>(operation: RemoteOperation, input: unknown, options?: OperationOptions) {
      if (phase !== "ready") throw new DomainAppError("Operation runtime is " + phase);
      const call = Promise.resolve().then(() => dispatch.call<T>(operation, input, options));
      active.add(call);
      try {
        return await call;
      } finally {
        active.delete(call);
      }
    },
  });
  function transition(action: "start" | "suspend" | "resume" | "stop") {
    return lock.runExclusive(async () => {
      const target = {
        start: "ready",
        suspend: "suspended",
        resume: "ready",
        stop: "idle",
      } as const;
      if (phase === target[action]) return;
      if (
        (action === "start" && phase !== "idle") ||
        (action === "resume" && phase !== "suspended") ||
        (action === "suspend" && phase !== "ready")
      )
        throw new DomainAppError(`Cannot ${action} from ${phase}`);
      phase = (
        {
          start: "starting",
          suspend: "suspending",
          resume: "resuming",
          stop: "stopping",
        } as const
      )[action];
      await Promise.allSettled([...active]);
      try {
        if (action === "stop") {
          const failures: unknown[] = [];
          for (const provider of [...opened].reverse()) {
            try {
              await provider.stop?.();
              opened.delete(provider);
            } catch (error) {
              failures.push(error);
            }
          }
          if (failures.length)
            throw new AggregateError(failures, "Could not stop operation providers");
        } else {
          for (const provider of action === "suspend" ? [...engines].reverse() : engines) {
            if (action === "start") opened.add(provider);
            await provider[action]?.();
          }
        }
        phase = target[action];
      } catch (error) {
        phase = "failed";
        throw error;
      }
    });
  }
  return {
    transport,
    start: () => transition("start"),
    suspend: () => transition("suspend"),
    resume: () => transition("resume"),
    stop: () => transition("stop"),
    health: () => ({
      phase,
      profile,
      active: active.size,
      providers: [...opened].map((p) => p.name),
    }),
    route(identity: string) {
      const route = routes.get(identity);
      return route ? { ...route } : undefined;
    },
  };
}
